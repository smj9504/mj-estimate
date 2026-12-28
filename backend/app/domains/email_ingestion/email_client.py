"""
IMAP email client for fetching emails with attachments.
Supports Gmail, Outlook, Yahoo, and custom IMAP servers.
"""

import binascii
import email
import email.message
import hashlib
import imaplib
import logging
import re
from dataclasses import dataclass, field
from datetime import datetime
from email.header import decode_header
from email.utils import parsedate_to_datetime
from typing import Iterator, List, Optional, Tuple

logger = logging.getLogger(__name__)

# What a mailer leaves in a plain part it built badly from its HTML: entities
# and pieces of tags. Angle brackets alone aren't it - plain mail quotes
# <name@host> and <https://...>.
_HTML_LEFTOVERS = re.compile(
    r"&(?:[a-z]+|#\d+|#x[0-9a-f]+);"
    r"|\b(?:style|class|href|src)\s*=\s*[\"']"
    r"|</?(?:a|b|i|p|br|hr|div|span|table|tr|td|img|font)(?:\s[^<>]*)?/?>",
    re.IGNORECASE,
)

# Characters senders pad a hidden preview line with
_INVISIBLE_CHARS = re.compile("[\u00ad\u034f\u200b-\u200d\u2060\ufeff]")

# Past this size a message is read part by part instead of whole. Parsing a
# message in one piece takes about seven times its size in memory: a 46MB
# email of inline photos took 323MB, more than the 512MB server had left, so
# every morning poll died on it and started over from the same day.
WHOLE_MESSAGE_MAX_BYTES = 8 * 1024 * 1024

# The words of a message come first in its body; quoted history and files
# follow. Header-and-text reads stop here.
TEXT_FETCH_BYTES = 1024 * 1024

# How far into a message read in parts the parts are listed
_MAX_PARTS_PER_LEVEL = 50
_MAX_PART_DEPTH = 3

_MESSAGE_SIZE_PATTERN = re.compile(rb"RFC822\.SIZE (\d+)")

# Gmail drops a long session now and then (2026-11-11: after 16 of one
# inbox's 371 messages). Carrying on over the dead socket failed every message after
# it one by one, and the poll still moved last_synced_at past them all.
_MAX_RECONNECTS = 3


@dataclass
class EmailAttachment:
    """Represents an email attachment"""
    filename: str
    content_type: str
    data: bytes
    sha256_hash: str = ""

    def __post_init__(self):
        if not self.sha256_hash and self.data:
            self.sha256_hash = hashlib.sha256(self.data).hexdigest()


@dataclass
class FetchedEmail:
    """Represents a fetched email with metadata and attachments"""
    message_id: str
    subject: str
    sender: str
    received_at: Optional[datetime]
    body_text: str
    body_html: str
    attachments: List[EmailAttachment] = field(default_factory=list)
    in_reply_to: str = ""
    references: str = ""
    to: str = ""
    cc: str = ""
    # Files on a message read in parts that weren't downloaded (all but PDFs)
    unread_attachment_names: List[str] = field(default_factory=list)

    @property
    def attachment_names(self) -> List[str]:
        """Every attached file's name, downloaded or not"""
        return [a.filename for a in self.attachments] + self.unread_attachment_names

    @property
    def pdf_attachments(self) -> List[EmailAttachment]:
        """Filter for PDF attachments only"""
        return [
            att for att in self.attachments
            if att.content_type == "application/pdf"
            or att.filename.lower().endswith(".pdf")
        ]


def _decode_header_value(value: str) -> str:
    """Decode RFC 2047 encoded header value"""
    if not value:
        return ""
    # Unfold: a long subject or file name arrives split over lines, and the
    # line breaks used to stay in it ("Sledding Hill\r\n Rd.pdf")
    value = re.sub(r"\r?\n(?=[ \t])", "", str(value))
    decoded_parts = decode_header(value)
    result = []
    for part, charset in decoded_parts:
        if isinstance(part, bytes):
            result.append(part.decode(charset or "utf-8", errors="replace"))
        else:
            result.append(part)
    return " ".join(result)


def _html_to_text(html: Optional[str]) -> str:
    """Rough plain text from an HTML body, for matching and snippets."""
    if not html:
        return ""
    import html as html_lib

    # Comments first: Outlook-only copies of the content sit inside them
    text = re.sub(r"(?s)<!--.*?-->", " ", html)
    text = re.sub(r"(?is)<(script|style|head)\b.*?</\1>", " ", text)
    # Preview lines and mobile-only copies. Stopping at the first closing tag
    # can leave hidden words in when these nest, but keeps visible ones
    text = re.sub(r"(?is)<(div|span|td)\b[^>]*\bdisplay\s*:\s*none[^>]*>.*?</\1>", " ", text)
    # Mailer codes in print too small to read. Only an element holding nothing
    # but text: layouts also set font-size:0 on wrappers around real content
    text = re.sub(
        r"(?is)<(div|span|td|p)\b[^>]*\bfont-size\s*:\s*(?:0(?![.\d])|[0-8](?:\.\d+)?px)[^>]*>[^<]*</\1>",
        " ",
        text,
    )
    # Line wraps in the source aren't line breaks; only the tags below are
    text = re.sub(r"\s+", " ", text)
    text = re.sub(r"(?i)<br\s*/?>|</(?:p|div|tr|li|h[1-6])>", "\n", text)
    # Inline tags don't separate words: Allstate<span></span>.com
    text = re.sub(r"(?i)</?(?:a|b|i|u|em|font|span|strong)\b[^>]*>", "", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html_lib.unescape(text)
    text = _INVISIBLE_CHARS.sub("", text).replace("\xa0", " ")
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r" ?\n ?", "\n", text)
    return re.sub(r"\n\s*\n+", "\n\n", text).strip()


def readable_plain_text(text_body: Optional[str], html_body: Optional[str]) -> Optional[str]:
    """The plain part, or the HTML part's words if the mailer botched the plain
    one. Allstate's auto-reply carries `&nbsp;` and `" style="color: ...` as its
    plain part, with the actual message only in the HTML."""
    if text_body and html_body and _HTML_LEFTOVERS.search(text_body):
        return _html_to_text(html_body) or text_body
    return text_body


def _extract_body(msg: email.message.Message) -> Tuple[str, str]:
    """Extract plain text and HTML body from email message"""
    text_body = ""
    html_body = ""

    if msg.is_multipart():
        for part in msg.walk():
            content_type = part.get_content_type()
            content_disposition = str(part.get("Content-Disposition", ""))

            # Skip attachments, and pictures and files shown inline: only the
            # text parts are kept, and decoding the rest as text cost memory
            if "attachment" in content_disposition or part.get_content_maintype() != "text":
                continue

            try:
                payload = part.get_payload(decode=True)
                if payload is None:
                    continue
                charset = part.get_content_charset() or "utf-8"
                decoded = payload.decode(charset, errors="replace")
            except Exception:
                continue

            if content_type == "text/plain" and not text_body:
                text_body = decoded
            elif content_type == "text/html" and not html_body:
                html_body = decoded
    else:
        try:
            payload = msg.get_payload(decode=True)
            if payload:
                charset = msg.get_content_charset() or "utf-8"
                decoded = payload.decode(charset, errors="replace")
                if msg.get_content_type() == "text/html":
                    html_body = decoded
                else:
                    text_body = decoded
        except Exception:
            pass

    return readable_plain_text(text_body, html_body), html_body


def _extract_attachments(msg: email.message.Message, max_size_mb: int = 50) -> List[EmailAttachment]:
    """Extract attachments from email message"""
    attachments = []
    max_size = max_size_mb * 1024 * 1024

    for part in msg.walk():
        content_disposition = str(part.get("Content-Disposition", ""))
        if "attachment" not in content_disposition and part.get_content_maintype() != "application":
            continue

        filename = part.get_filename()
        if not filename:
            continue

        filename = _decode_header_value(filename)
        content_type = part.get_content_type()

        try:
            data = part.get_payload(decode=True)
            if data is None or len(data) > max_size:
                continue

            attachments.append(EmailAttachment(
                filename=filename,
                content_type=content_type,
                data=data,
            ))
        except Exception as e:
            logger.warning(f"Failed to extract attachment {filename}: {e}")

    return attachments


def _decode_part(part: email.message.Message, header: bytes, body: bytes) -> Optional[bytes]:
    """One downloaded part's file. `part` is its parsed header.

    Base64, which is how files are sent, is decoded straight from the bytes:
    the email parser needs over seven times the file's size to do the same.
    """
    encoding = str(part.get("Content-Transfer-Encoding", "")).strip().lower()
    if encoding == "base64":
        try:
            return binascii.a2b_base64(body)
        except binascii.Error:
            pass  # broken padding, which the parser repairs
    return email.message_from_bytes(header + body).get_payload(decode=True)


class IMAPClient:
    """IMAP client for fetching emails from a mailbox"""

    # Connection timeout in seconds (prevents hanging on slow IMAP servers)
    DEFAULT_TIMEOUT = 30

    def __init__(
        self,
        server: str,
        port: int,
        username: str,
        password: str,
        use_ssl: bool = True,
        oauth_access_token: Optional[str] = None,
        timeout: int = DEFAULT_TIMEOUT,
    ):
        self.server = server
        self.port = port
        self.username = username
        self.password = password
        self.use_ssl = use_ssl
        self.oauth_access_token = oauth_access_token
        self.timeout = timeout
        self._connection: Optional[imaplib.IMAP4] = None

    def connect(self) -> None:
        """Establish IMAP connection and login"""
        if self.use_ssl:
            self._connection = imaplib.IMAP4_SSL(
                self.server, self.port, timeout=self.timeout
            )
        else:
            self._connection = imaplib.IMAP4(
                self.server, self.port, timeout=self.timeout
            )

        if self.oauth_access_token:
            import base64
            auth_string = (
                f"user={self.username}\x01"
                f"auth=Bearer {self.oauth_access_token}\x01\x01"
            )
            self._connection.authenticate(
                "XOAUTH2",
                lambda x: auth_string.encode(),
            )
        else:
            self._connection.login(self.username, self.password)

    def disconnect(self) -> None:
        """Close IMAP connection"""
        if self._connection:
            try:
                self._connection.logout()
            except Exception:
                pass
            self._connection = None

    def test_connection(self) -> Tuple[bool, str, Optional[int]]:
        """Test connection and return (success, message, inbox_count)"""
        try:
            self.connect()
            status, data = self._connection.select("INBOX", readonly=True)
            if status != "OK":
                return False, f"Cannot access INBOX: {status}", None
            inbox_count = int(data[0])
            self.disconnect()
            return True, "Connection successful", inbox_count
        except imaplib.IMAP4.error as e:
            return False, f"IMAP error: {str(e)}", None
        except Exception as e:
            return False, f"Connection failed: {str(e)}", None
        finally:
            self.disconnect()

    def fetch_unseen_with_attachments(
        self,
        since_date: Optional[datetime] = None,
        limit: int = 50,
        unseen_only: bool = False,
    ) -> List[FetchedEmail]:
        """Fetch emails that have attachments (see fetch_emails)."""
        return [
            e for e in self.fetch_emails(since_date, limit, unseen_only)
            if e.attachments
        ]

    def fetch_emails(
        self,
        since_date: Optional[datetime] = None,
        limit: int = 50,
        unseen_only: bool = False,
    ) -> Iterator[FetchedEmail]:
        """
        Fetch INBOX emails, with or without attachments, one at a time.

        By default this scans regardless of the \\Seen flag: whether someone
        happened to open a message in Gmail says nothing about whether its
        attachment belongs on a claim, and filtering on UNSEEN permanently
        hid the majority of the inbox (76% of one account's 2026 mail was
        already read). Dedup is handled downstream by the
        (message_id, attachment_hash) unique index, so re-scanning already
        processed mail is cheap and safe.

        A generator, not a list: a poll catching up on weeks of mail would
        otherwise hold every attachment in memory at once and could take the
        server down. Finish with each message before asking for the next.

        Pass unseen_only=True to restore the old narrow behaviour.
        """
        try:
            self.connect()
            self._connection.select("INBOX")

            # Build search criteria
            criteria = []
            if unseen_only:
                criteria.append("UNSEEN")
            if since_date:
                date_str = since_date.strftime("%d-%b-%Y")
                criteria.append(f'SINCE {date_str}')
            if not criteria:
                criteria.append("ALL")

            search_query = f'({" ".join(criteria)})'
            status, message_ids = self._connection.search(None, search_query)

            if status != "OK" or not message_ids[0]:
                return

            ids = message_ids[0].split()
            if len(ids) > limit:
                logger.warning(
                    f"{len(ids)} messages match {search_query}; "
                    f"reading only the newest {limit}"
                )
            # Process most recent first, limit count
            yield from self._fetch_each(ids[-limit:], readonly=False)

        except Exception as e:
            logger.error(f"Error fetching emails: {e}")
            raise
        finally:
            self.disconnect()

    def search_emails(
        self,
        criteria: List[str],
        since_date: Optional[datetime] = None,
        limit: int = 50,
    ) -> Iterator[FetchedEmail]:
        """Fetch INBOX messages matching any of the search terms (e.g.
        'FROM "adjuster@carrier.com"'), the newest `limit` overall.

        One search per term rather than nested ORs, so a term the server
        rejects doesn't sink the others. Read-only and BODY.PEEK, so
        nothing is marked read.

        A generator, like fetch_emails: a claim's mail is kept with its
        attachments, so only one message's files should be in memory at a
        time. Finish with each message before asking for the next.
        """
        since = f" SINCE {since_date.strftime('%d-%b-%Y')}" if since_date else ""

        try:
            self.connect()
            self._connection.select("INBOX", readonly=True)

            msg_nums: set = set()
            for term in criteria:
                try:
                    status, data = self._connection.search(None, f"({term}{since})")
                except imaplib.IMAP4.error as e:
                    logger.debug(f"IMAP search failed for {term}: {e}")
                    continue
                if status == "OK" and data[0]:
                    msg_nums.update(data[0].split())

            yield from self._fetch_each(sorted(msg_nums, key=int)[-limit:], readonly=True)

        except Exception as e:
            logger.error(f"Error searching emails: {e}")
            raise
        finally:
            self.disconnect()

    def _fetch_each(self, msg_ids: List[bytes], readonly: bool) -> Iterator[FetchedEmail]:
        """The messages one at a time, from the INBOX already selected.

        A message that can't be read is skipped. A dropped connection is
        opened again and the message tried again, up to _MAX_RECONNECTS times
        in all; past that the error goes up, so a poll ends without moving
        last_synced_at and the next one starts from the same day.
        """
        reconnects = 0
        for msg_id in msg_ids:
            while True:
                try:
                    fetched = self._fetch_single(msg_id)
                    break
                except (imaplib.IMAP4.abort, OSError) as e:
                    if reconnects >= _MAX_RECONNECTS:
                        raise
                    reconnects += 1
                    logger.warning(f"IMAP connection lost at email {msg_id}: {e}; reconnecting")
                    self.disconnect()
                    self.connect()
                    self._connection.select("INBOX", readonly=readonly)
                except Exception as e:
                    logger.warning(f"Failed to fetch email {msg_id}: {e}")
                    fetched = None
                    break
            if fetched:
                yield fetched

    def _fetch_single(self, msg_id: bytes) -> Optional[FetchedEmail]:
        """Fetch a single email by its IMAP sequence ID"""
        size = self._message_size(msg_id)
        if size is not None and size > WHOLE_MESSAGE_MAX_BYTES:
            return self._fetch_in_parts(msg_id, size)

        # BODY.PEEK[] rather than RFC822: RFC822 sets \Seen, and now that
        # every message is fetched (not just ones with attachments) a poll
        # would mark the whole inbox read in Gmail.
        status, data = self._connection.fetch(msg_id, "(BODY.PEEK[])")
        if status != "OK" or not data or not data[0]:
            return None

        raw = data[0][1]
        msg = email.message_from_bytes(raw)

        # Extract Message-ID
        message_id = msg.get("Message-ID", "").strip()
        if not message_id:
            # Generate fallback from date + subject hash
            fallback = f"{msg.get('Date', '')}-{msg.get('Subject', '')}"
            message_id = f"<{hashlib.md5(fallback.encode()).hexdigest()}@fallback>"

        subject = _decode_header_value(msg.get("Subject", ""))
        sender = _decode_header_value(msg.get("From", ""))

        # Parse received date
        received_at = None
        date_str = msg.get("Date")
        if date_str:
            try:
                received_at = parsedate_to_datetime(date_str)
            except Exception:
                pass

        in_reply_to = msg.get("In-Reply-To", "").strip()
        references = msg.get("References", "").strip()
        to = _decode_header_value(msg.get("To", ""))
        cc = _decode_header_value(msg.get("Cc", ""))

        text_body, html_body = _extract_body(msg)
        attachments = _extract_attachments(msg)

        return FetchedEmail(
            message_id=message_id,
            subject=subject,
            sender=sender,
            received_at=received_at,
            body_text=text_body,
            body_html=html_body,
            attachments=attachments,
            in_reply_to=in_reply_to,
            references=references,
            to=to,
            cc=cc,
        )

    def _message_size(self, msg_id: bytes) -> Optional[int]:
        """The message's size in bytes as the server stores it, or None if
        the server didn't say."""
        try:
            status, data = self._connection.fetch(msg_id, "(RFC822.SIZE)")
        except imaplib.IMAP4.abort:
            raise  # connection lost: _fetch_each reads the message again
        except imaplib.IMAP4.error as e:
            logger.debug(f"Size fetch failed for {msg_id}: {e}")
            return None
        if status != "OK" or not data:
            return None
        for item in data:
            line = item[0] if isinstance(item, tuple) else item
            if isinstance(line, bytes):
                match = _MESSAGE_SIZE_PATTERN.search(line)
                if match:
                    return int(match.group(1))
        return None

    def _fetch_section(self, msg_id: bytes, section: str) -> Optional[bytes]:
        """One body section's bytes (e.g. "2", "1.2.MIME"), or None when the
        message has no such part."""
        status, data = self._connection.fetch(msg_id, f"(BODY.PEEK[{section}])")
        if status != "OK" or not data:
            return None
        for item in data:
            if isinstance(item, tuple) and len(item) == 2 and item[1]:
                return item[1]
        return None

    def _leaf_parts(self, msg_id: bytes, prefix: str = "", depth: int = 0):
        """(section, MIME header bytes) for each non-container part, in
        order, read from the server one header at a time."""
        for number in range(1, _MAX_PARTS_PER_LEVEL + 1):
            section = f"{prefix}{number}"
            try:
                header = self._fetch_section(msg_id, f"{section}.MIME")
            except imaplib.IMAP4.abort:
                raise  # connection lost: _fetch_each reads the message again
            except imaplib.IMAP4.error:
                return
            if not header:
                return
            part = email.message_from_bytes(header)
            nested = part.get_content_maintype() == "multipart" or (
                part.get_content_type() == "message/rfc822"
            )
            if nested:
                if depth < _MAX_PART_DEPTH:
                    yield from self._leaf_parts(msg_id, f"{section}.", depth + 1)
                continue
            yield section, header

    def _fetch_in_parts(self, msg_id: bytes, size: int) -> Optional[FetchedEmail]:
        """A message too big to parse whole: its headers and the start of its
        text, then each part's own headers, downloading only PDF files and
        those one at a time. Other files are kept by name only.

        A forwarded message nested deeper than _MAX_PART_DEPTH keeps its
        files unread.
        """
        fetched = self._fetch_headers_only(msg_id)
        if fetched is None:
            return None

        for section, header in self._leaf_parts(msg_id):
            part = email.message_from_bytes(header)
            disposition = str(part.get("Content-Disposition", ""))
            # Same rule as _extract_attachments
            if "attachment" not in disposition and part.get_content_maintype() != "application":
                continue
            filename = part.get_filename()
            if not filename:
                continue
            filename = _decode_header_value(filename)
            content_type = part.get_content_type()
            if not (content_type == "application/pdf" or filename.lower().endswith(".pdf")):
                fetched.unread_attachment_names.append(filename)
                continue
            try:
                body = self._fetch_section(msg_id, section)
                data = _decode_part(part, header, body or b"")
                del body
            except (imaplib.IMAP4.abort, OSError):
                raise  # connection lost: _fetch_each reads the message again
            except Exception as e:
                logger.warning(f"Failed to read attachment {filename}: {e}")
                fetched.unread_attachment_names.append(filename)
                continue
            if not data or len(data) > 50 * 1024 * 1024:
                fetched.unread_attachment_names.append(filename)
                continue
            fetched.attachments.append(EmailAttachment(
                filename=filename, content_type=content_type, data=data,
            ))

        logger.info(
            f"Message {fetched.message_id} is {size / 1e6:.1f}MB: read in parts, "
            f"{len(fetched.attachments)} PDF(s) downloaded, "
            f"{len(fetched.unread_attachment_names)} other file(s) left on the server"
        )
        return fetched

    def _fetch_headers_only(self, msg_id: bytes) -> Optional[FetchedEmail]:
        """Fetch only headers + text body (no attachments) for reply tracking.

        Uses BODY.PEEK[HEADER] + BODY.PEEK[TEXT] instead of full RFC822,
        significantly faster for emails with large attachments. Only the
        first TEXT_FETCH_BYTES of the body are read: the text comes first,
        and a whole 46MB body held at once is what took the server down.
        """
        try:
            # Fetch headers only first
            status, data = self._connection.fetch(
                msg_id, f"(BODY.PEEK[HEADER] BODY.PEEK[TEXT]<0.{TEXT_FETCH_BYTES}>)"
            )
            if status != "OK" or not data:
                return None

            headers_raw = None
            text_raw = None
            for item in data:
                if isinstance(item, tuple) and len(item) == 2:
                    desc = item[0].decode() if isinstance(item[0], bytes) else str(item[0])
                    if "HEADER" in desc:
                        headers_raw = item[1]
                    elif "TEXT" in desc:
                        text_raw = item[1]

            if not headers_raw:
                return None

            msg = email.message_from_bytes(headers_raw)
            message_id = msg.get("Message-ID", "").strip()
            if not message_id:
                fallback = f"{msg.get('Date', '')}-{msg.get('Subject', '')}"
                message_id = f"<{hashlib.md5(fallback.encode()).hexdigest()}@fallback>"

            subject = _decode_header_value(msg.get("Subject", ""))
            sender = _decode_header_value(msg.get("From", ""))

            received_at = None
            date_str = msg.get("Date")
            if date_str:
                try:
                    received_at = parsedate_to_datetime(date_str)
                except Exception:
                    pass

            in_reply_to = msg.get("In-Reply-To", "").strip()
            references = msg.get("References", "").strip()

            # Parse text body.
            #
            # BODY.PEEK[HEADER] and BODY.PEEK[TEXT] are fetched separately, so
            # `msg` here holds headers only and `text_raw` is the raw body. For
            # a multipart message (any Gmail/Outlook reply) that body is the
            # full MIME structure - boundary markers and per-part headers
            # included - so it must be re-joined with the headers and walked,
            # not decoded as a single blob. Decoding it directly used to leak
            # "--00000000000026b1eb065b0133ce / Content-Type: ..." into
            # body_text, and from there into reply summaries.
            body_text = ""
            body_html = ""
            if text_raw:
                try:
                    full = email.message_from_bytes(
                        headers_raw.rstrip() + b"\r\n\r\n" + text_raw
                    )
                    body_text, body_html = _extract_body(full)
                except Exception:
                    body_text = ""
                    body_html = ""

                # Fall back to treating the payload as a single flat body
                # (non-multipart mail, or a structure we failed to parse).
                if not body_text and not body_html:
                    try:
                        charset = msg.get_content_charset() or "utf-8"
                        content_type = msg.get_content_type() or "text/plain"
                        decoded = text_raw.decode(charset, errors="replace")
                    except Exception:
                        content_type = "text/plain"
                        decoded = text_raw.decode("utf-8", errors="replace")
                    if content_type == "text/html":
                        body_html = decoded
                    else:
                        body_text = decoded

            return FetchedEmail(
                message_id=message_id,
                subject=subject,
                sender=sender,
                received_at=received_at,
                body_text=body_text,
                body_html=body_html,
                attachments=[],
                in_reply_to=in_reply_to,
                references=references,
                to=_decode_header_value(msg.get("To", "")),
                cc=_decode_header_value(msg.get("Cc", "")),
            )
        except (imaplib.IMAP4.abort, OSError):
            raise  # connection lost: _fetch_each reads the message again
        except Exception as e:
            logger.warning(f"Header-only fetch failed for {msg_id}: {e}")
            return None

    def fetch_replies(
        self,
        original_message_ids: List[str],
        since_date: Optional[datetime] = None,
        limit: int = 200,
    ) -> List[FetchedEmail]:
        """
        Search IMAP INBOX for replies to the given Message-IDs.

        Batches searches to reduce IMAP round-trips and uses header-only
        fetch for speed. Falls back to a broad scan if no results are found.
        """
        if not original_message_ids:
            return []

        results: List[FetchedEmail] = []
        seen_msg_nums: set = set()

        try:
            self.connect()
            self._connection.select("INBOX", readonly=True)

            # Batch HEADER searches in groups to reduce round-trips
            batch_size = 5
            for i in range(0, len(original_message_ids), batch_size):
                batch = original_message_ids[i:i + batch_size]
                for orig_id in batch:
                    try:
                        for header_name in ("In-Reply-To", "References"):
                            status, data = self._connection.search(
                                None,
                                f'(HEADER "{header_name}" "{orig_id}")',
                            )
                            if status == "OK" and data[0]:
                                for msg_num in data[0].split():
                                    if msg_num in seen_msg_nums:
                                        continue
                                    seen_msg_nums.add(msg_num)
                                    fetched = self._fetch_headers_only(msg_num)
                                    if fetched:
                                        results.append(fetched)
                    except Exception as e:
                        logger.debug(
                            f"HEADER search failed for {orig_id}: {e}"
                        )
                        continue

            # Fallback: limited scan of recent "Re:" emails
            if not results:
                results = self._fallback_scan(
                    original_message_ids, since_date, limit
                )

        except Exception as e:
            logger.error(f"Error fetching replies: {e}")
            raise
        finally:
            self.disconnect()

        return results

    def _fallback_scan(
        self,
        original_message_ids: List[str],
        since_date: Optional[datetime],
        limit: int,
    ) -> List[FetchedEmail]:
        """Scan recent INBOX emails and check headers locally."""
        results: List[FetchedEmail] = []
        message_id_set = set(original_message_ids)

        criteria = []
        if since_date:
            date_str = since_date.strftime("%d-%b-%Y")
            criteria.append(f"SINCE {date_str}")
        criteria.append('SUBJECT "Re:"')

        search_query = f'({" ".join(criteria)})'
        status, message_nums = self._connection.search(None, search_query)

        if status != "OK" or not message_nums[0]:
            return results

        ids = message_nums[0].split()
        ids = ids[-limit:]

        for msg_id in ids:
            try:
                fetched = self._fetch_headers_only(msg_id)
                if not fetched:
                    continue

                matched = False
                if fetched.in_reply_to:
                    matched = fetched.in_reply_to in message_id_set
                if not matched and fetched.references:
                    matched = any(
                        mid in fetched.references for mid in message_id_set
                    )

                if matched:
                    results.append(fetched)
            except Exception as e:
                logger.warning(
                    f"Error in fallback scan for msg {msg_id}: {e}"
                )
                continue

        return results

    def fetch_replies_by_subject(
        self,
        subjects: List[str],
        since_date: Optional[datetime] = None,
        limit: int = 200,
    ) -> List[FetchedEmail]:
        """Search INBOX for reply emails matching subjects.

        Uses header-only fetch for speed.
        Used as a fallback when smtp_message_id is not available.
        """
        if not subjects:
            return []

        results: List[FetchedEmail] = []
        seen_msg_nums: set = set()

        try:
            self.connect()
            self._connection.select("INBOX", readonly=True)

            date_criteria = ""
            if since_date:
                date_str = since_date.strftime("%d-%b-%Y")
                date_criteria = f' SINCE {date_str}'

            for subj in subjects[:30]:  # Reduced from 50 to limit searches
                try:
                    search_subj = subj[:100]
                    criteria = f'(SUBJECT "Re: {search_subj}"{date_criteria})'
                    status, data = self._connection.search(
                        None, criteria
                    )
                    if status == "OK" and data[0]:
                        for msg_num in data[0].split()[-limit:]:
                            if msg_num in seen_msg_nums:
                                continue
                            seen_msg_nums.add(msg_num)
                            fetched = self._fetch_headers_only(msg_num)
                            if fetched:
                                results.append(fetched)
                except Exception as e:
                    logger.debug(
                        f"Subject search failed for '{subj[:50]}': {e}"
                    )
                    continue

        except Exception as e:
            logger.error(f"Error in subject-based reply search: {e}")
            raise
        finally:
            self.disconnect()

        return results

    def __enter__(self):
        self.connect()
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self.disconnect()
