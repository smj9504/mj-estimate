"""
CompanyCam API Client

Handles all API communication with CompanyCam:
- Authentication
- Photo retrieval
- Project information
- Webhook signature verification
"""

import asyncio
import base64
import hashlib
import hmac
import logging
from typing import Any, Dict, Optional

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)


class CompanyCamProjectGone(httpx.HTTPStatusError):
    """
    CompanyCam answered 404 for a project's photos. A project deleted there
    still answers for itself, with status "deleted", but not for its photos.
    Still an HTTPStatusError, so callers catching those see no change.
    """

    def __init__(self, project_id: int, error: httpx.HTTPStatusError):
        self.project_id = project_id
        super().__init__(
            f"CompanyCam project {project_id} wasn't found: it was deleted in "
            "CompanyCam, or the ID is wrong. Link the project the photos are in now.",
            request=error.request,
            response=error.response,
        )


class CompanyCamClient:
    """
    CompanyCam API v2 Client

    Documentation: https://docs.companycam.com/

    Supports reusable async HTTP client for connection pooling.
    Use as async context manager for best performance:

        async with CompanyCamClient() as client:
            photos = await client.list_project_photos(project_id)
            for photo in photos:
                data = await client.download_photo(photo_url)
    """

    # Photo download retry policy (CDN drops pooled connections under load)
    DOWNLOAD_MAX_ATTEMPTS = 3
    DOWNLOAD_RETRY_BASE_DELAY = 1.0

    def __init__(self, api_key: Optional[str] = None):
        """
        Initialize CompanyCam client

        Args:
            api_key: CompanyCam API key (uses settings.COMPANYCAM_API_KEY if not provided)
        """
        self.api_key = api_key or settings.COMPANYCAM_API_KEY
        self.base_url = "https://api.companycam.com/v2"
        self.timeout = 30.0
        self._shared_client: Optional[httpx.AsyncClient] = None

        if not self.api_key:
            logger.warning("CompanyCam API key not configured")

    async def __aenter__(self):
        """Create shared async client for connection pooling."""
        self._shared_client = httpx.AsyncClient(
            timeout=self.timeout,
            headers=self.headers,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10)
        )
        return self

    async def __aexit__(self, exc_type, exc_val, exc_tb):
        """Close shared async client."""
        if self._shared_client:
            await self._shared_client.aclose()
            self._shared_client = None

    def _get_client(self, timeout: Optional[float] = None) -> httpx.AsyncClient:
        """
        Get the shared client or create a one-off client.
        When used as context manager, returns the shared pooled client.
        """
        if self._shared_client:
            return self._shared_client
        # Fallback: create a new client (backward compatible)
        return httpx.AsyncClient(timeout=timeout or self.timeout)

    @property
    def headers(self) -> Dict[str, str]:
        """Get default headers for API requests"""
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "application/json",
            "Content-Type": "application/json"
        }

    async def get_photo(self, photo_id: int) -> Dict[str, Any]:
        """
        Get photo details from CompanyCam

        Args:
            photo_id: CompanyCam photo ID

        Returns:
            Photo details dictionary

        Raises:
            httpx.HTTPError: If API request fails
        """
        url = f"{self.base_url}/photos/{photo_id}"

        try:
            if self._shared_client:
                response = await self._shared_client.get(url, headers=self.headers)
                response.raise_for_status()
                return response.json()
            else:
                async with httpx.AsyncClient(timeout=self.timeout) as client:
                    response = await client.get(url, headers=self.headers)
                    response.raise_for_status()
                    return response.json()

        except httpx.HTTPError as e:
            logger.error(f"Failed to get photo {photo_id} from CompanyCam: {e}")
            raise

    def get_photo_url(self, photo_id: str) -> Optional[str]:
        """
        Get photo URL from CompanyCam (synchronous)

        Args:
            photo_id: CompanyCam photo ID (as string)

        Returns:
            Photo URL or None if not found

        Raises:
            httpx.HTTPError: If API request fails
        """
        url = f"{self.base_url}/photos/{photo_id}"

        try:
            with httpx.Client(timeout=self.timeout) as client:
                response = client.get(url, headers=self.headers)
                response.raise_for_status()
                photo_data = response.json()

                # Log full response to understand structure
                logger.debug(
                    f"CompanyCam photo {photo_id} response keys: "
                    f"{list(photo_data.keys())}"
                )

                # Extract photo URL from response
                # Try 'uris' field FIRST as it contains CDN URLs that don't require auth
                photo_url = None

                # Handle 'uris' field which can be dict or list (PRIORITY: check this first)
                if 'uris' in photo_data:
                    uris = photo_data['uris']
                    logger.info(
                        f"CompanyCam photo {photo_id} uris structure: "
                        f"type={type(uris)}, value={uris}"
                    )

                    if isinstance(uris, dict):
                        # Handle dict structure
                        photo_url = (
                            uris.get('original') or
                            uris.get('large') or
                            uris.get('medium')
                        )
                    elif isinstance(uris, list) and len(uris) > 0:
                        # Handle list structure - find best quality
                        for uri_item in uris:
                            if isinstance(uri_item, dict):
                                # Look for 'original' or 'large'
                                if (uri_item.get('size') == 'original' or
                                        uri_item.get('type') == 'original'):
                                    photo_url = (
                                        uri_item.get('uri') or
                                        uri_item.get('url')
                                    )
                                    break
                        # If no 'original' found, take first one
                        if not photo_url and isinstance(uris[0], dict):
                            photo_url = (
                                uris[0].get('uri') or
                                uris[0].get('url')
                            )
                        elif not photo_url and isinstance(uris[0], str):
                            photo_url = uris[0]

                # Fallback to direct URL fields if uris didn't work
                if not photo_url:
                    logger.info(
                        f"CompanyCam photo {photo_id}: uris field didn't provide URL, "
                        f"trying fallback fields"
                    )
                    photo_url = (
                        photo_data.get('uri') or
                        photo_data.get('url') or
                        photo_data.get('photo_url') or
                        photo_data.get('image_url')
                    )

                if not photo_url:
                    logger.warning(
                        f"No photo URL found in CompanyCam photo "
                        f"{photo_id} response. Available keys: "
                        f"{list(photo_data.keys())}"
                    )
                    logger.debug(f"Full response data: {photo_data}")
                    return None

                logger.info(
                    f"Successfully retrieved CompanyCam photo URL "
                    f"for {photo_id}"
                )
                return photo_url

        except httpx.HTTPError as e:
            logger.error(
                f"Failed to get photo URL for {photo_id} "
                f"from CompanyCam: {e}"
            )
            raise

    async def get_project(self, project_id: int) -> Dict[str, Any]:
        """
        Get project details from CompanyCam

        Args:
            project_id: CompanyCam project ID

        Returns:
            Project details dictionary

        Raises:
            httpx.HTTPError: If API request fails
        """
        url = f"{self.base_url}/projects/{project_id}"

        try:
            if self._shared_client:
                response = await self._shared_client.get(url, headers=self.headers)
                response.raise_for_status()
                return response.json()
            else:
                async with httpx.AsyncClient(timeout=self.timeout) as client:
                    response = await client.get(url, headers=self.headers)
                    response.raise_for_status()
                    return response.json()

        except httpx.HTTPError as e:
            logger.error(f"Failed to get project {project_id} from CompanyCam: {e}")
            raise

    async def download_photo(self, photo_url: str) -> bytes:
        """
        Download photo file from CompanyCam URL

        Args:
            photo_url: Photo URL from CompanyCam

        Returns:
            Photo file bytes

        Raises:
            httpx.HTTPError: If download fails
        """
        last_exc: Optional[Exception] = None
        for attempt in range(1, self.DOWNLOAD_MAX_ATTEMPTS + 1):
            try:
                if self._shared_client:
                    response = await self._shared_client.get(
                        photo_url, headers=self.headers, timeout=60.0
                    )
                    response.raise_for_status()
                    return response.content
                else:
                    async with httpx.AsyncClient(timeout=60.0) as client:
                        response = await client.get(
                            photo_url, headers=self.headers
                        )
                        response.raise_for_status()
                        return response.content

            except httpx.HTTPError as e:
                last_exc = e
                if (
                    attempt < self.DOWNLOAD_MAX_ATTEMPTS
                    and self._is_retryable_download_error(e)
                ):
                    delay = self.DOWNLOAD_RETRY_BASE_DELAY * (2 ** (attempt - 1))
                    logger.warning(
                        f"Transient error downloading photo "
                        f"(attempt {attempt}/{self.DOWNLOAD_MAX_ATTEMPTS}, "
                        f"retrying in {delay:.1f}s): "
                        f"{type(e).__name__}: {e} - {photo_url}"
                    )
                    await asyncio.sleep(delay)
                    continue
                break

        logger.error(
            f"Failed to download photo from {photo_url}: "
            f"{type(last_exc).__name__}: {last_exc}"
        )
        raise last_exc

    @staticmethod
    def _is_retryable_download_error(exc: httpx.HTTPError) -> bool:
        """
        Connection drops (ReadError, RemoteProtocolError "Server disconnected"),
        timeouts, 429 and 5xx from the CompanyCam image CDN are transient.
        A retry opens a fresh connection since httpx discards the broken one.
        """
        if isinstance(exc, httpx.HTTPStatusError):
            status = exc.response.status_code
            return status == 429 or status >= 500
        return isinstance(exc, (httpx.TransportError, httpx.TimeoutException))

    async def get_photos_batch(self, photo_ids: list[int]) -> Dict[int, Dict[str, Any]]:
        """
        Get multiple photos details from CompanyCam in batch

        Note: CompanyCam API doesn't have a native batch endpoint,
        so we make parallel requests for efficiency.

        Args:
            photo_ids: List of CompanyCam photo IDs

        Returns:
            Dictionary mapping photo_id to photo details
            {photo_id: {uris: [...], ...}, ...}
        """
        results = {}

        try:
            # Use shorter timeout for batch requests to prevent blocking
            # Individual requests will timeout after 2 seconds
            async with httpx.AsyncClient(timeout=2.0) as client:
                # Create tasks for parallel requests
                tasks = []
                for photo_id in photo_ids:
                    url = f"{self.base_url}/photos/{photo_id}"
                    tasks.append(client.get(url, headers=self.headers))

                # Execute all requests in parallel with return_exceptions to handle timeouts gracefully
                responses = await asyncio.gather(*tasks, return_exceptions=True)

                # Process responses
                for photo_id, response in zip(photo_ids, responses):
                    if isinstance(response, Exception):
                        logger.error(f"Failed to get photo {photo_id}: {response}")
                        continue

                    try:
                        response.raise_for_status()
                        photo_data = response.json()
                        results[photo_id] = photo_data
                    except Exception as e:
                        logger.error(f"Failed to parse photo {photo_id} response: {e}")
                        continue

                logger.info(f"Batch fetched {len(results)}/{len(photo_ids)} photos from CompanyCam")
                return results

        except Exception as e:
            logger.error(f"Failed to batch fetch photos: {e}")
            raise

    async def get_project_photos(
        self,
        project_id: int,
        limit: Optional[int] = None,
        fetch_all: bool = True
    ) -> list:
        """
        Get photos from a project with optional pagination.

        Args:
            project_id: CompanyCam project ID
            limit: Maximum number of photos to return (None = no limit when fetch_all=True)
            fetch_all: If True, fetch all photos using pagination (default: True)
                       If False, only fetch first page with `limit` photos

        Returns:
            List of photo dictionaries

        Raises:
            httpx.HTTPError: If API request fails
        """
        try:
            all_photos = []
            page = 1
            per_page = 100  # Max allowed by CompanyCam API

            while True:
                result = await self.list_project_photos(project_id, page=page, per_page=per_page)

                # Handle both direct list response and paginated dict response
                if isinstance(result, list):
                    photos = result
                elif isinstance(result, dict):
                    photos = result.get("data", [])
                else:
                    logger.warning(f"Unexpected response type from CompanyCam API: {type(result)}")
                    break

                if not photos:
                    break

                all_photos.extend(photos)

                # Check if we should stop pagination
                if not fetch_all:
                    # Only fetch first page
                    break

                if limit and len(all_photos) >= limit:
                    # Reached the limit
                    all_photos = all_photos[:limit]
                    break

                if len(photos) < per_page:
                    # No more pages
                    break

                page += 1

                # Safety limit to prevent infinite loops
                if page > 100:
                    logger.warning(f"Reached page limit (100) for project {project_id}")
                    break

            logger.info(f"Fetched {len(all_photos)} photos from CompanyCam project {project_id}")
            return all_photos

        except CompanyCamProjectGone:
            # Logged where it was raised; not an error of ours
            raise
        except Exception as e:
            logger.error(f"Failed to get photos for project {project_id}: {e}")
            # Not an empty list: the webhook takes photos missing from it as deleted
            raise

    async def get_project_videos(self, project_id: int) -> list:
        """
        Get every video of a project. Videos aren't in the photos list: they have
        an endpoint of their own, paged the same way.

        Raises:
            httpx.HTTPError: If API request fails
        """
        url = f"{self.base_url}/projects/{project_id}/videos"
        per_page = 100
        videos: list = []
        client = self._get_client()
        try:
            for page in range(1, 101):
                response = await client.get(
                    url, headers=self.headers, params={"page": page, "per_page": per_page}
                )
                response.raise_for_status()
                batch = response.json()
                if not isinstance(batch, list) or not batch:
                    break
                videos.extend(batch)
                if len(batch) < per_page:
                    break
        finally:
            if client is not self._shared_client:
                await client.aclose()
        logger.info(f"Fetched {len(videos)} videos from CompanyCam project {project_id}")
        return videos

    async def get_project_videos_as_media(self, project_id: int, strict: bool = False) -> list:
        """
        A project's videos in the shape that sits in one list with its photos.
        Unless strict, a failure leaves out the videos rather than the photos.
        """
        from .utils import videos_as_media

        try:
            return videos_as_media(await self.get_project_videos(project_id))
        except httpx.HTTPError as e:
            logger.error(f"Failed to get videos for project {project_id}: {e}")
            if strict:
                raise
            return []

    async def list_project_photos(
        self,
        project_id: int,
        page: int = 1,
        per_page: int = 100
    ) -> Dict[str, Any]:
        """
        List all photos for a project

        Args:
            project_id: CompanyCam project ID
            page: Page number (1-indexed)
            per_page: Photos per page (max 100)

        Returns:
            Paginated photo list

        Raises:
            httpx.HTTPError: If API request fails
        """
        url = f"{self.base_url}/projects/{project_id}/photos"
        params = {
            "page": page,
            "per_page": min(per_page, 100)
        }

        try:
            if self._shared_client:
                response = await self._shared_client.get(
                    url, headers=self.headers, params=params
                )
                response.raise_for_status()
                return response.json()
            else:
                async with httpx.AsyncClient(
                    timeout=self.timeout
                ) as client:
                    response = await client.get(
                        url, headers=self.headers, params=params
                    )
                    response.raise_for_status()
                    return response.json()

        except httpx.HTTPStatusError as e:
            if e.response.status_code == 404:
                logger.warning(f"CompanyCam project {project_id} answers 404 for its photos: deleted there, or a wrong ID")
                raise CompanyCamProjectGone(project_id, e) from e
            logger.error(f"Failed to list photos for project {project_id}: {e}")
            raise
        except httpx.HTTPError as e:
            logger.error(
                f"Failed to list photos for project "
                f"{project_id}: {e}"
            )
            raise

    @staticmethod
    def verify_webhook_signature(
        payload: bytes,
        signature: str,
        webhook_token: Optional[str] = None
    ) -> bool:
        """
        Verify webhook signature from CompanyCam

        CompanyCam signs webhook payloads with HMAC-SHA1.
        The signature is in the X-CompanyCam-Signature header.

        Args:
            payload: Raw request body (bytes)
            signature: Signature from X-CompanyCam-Signature header
            webhook_token: Webhook token (uses settings.COMPANYCAM_WEBHOOK_TOKEN if not provided)

        Returns:
            True if signature is valid, False otherwise
        """
        token = webhook_token or settings.COMPANYCAM_WEBHOOK_TOKEN

        if not token:
            logger.warning("CompanyCam webhook token not configured")
            return False

        try:
            # Calculate expected signature using HMAC-SHA1
            expected_signature = base64.b64encode(
                hmac.new(
                    token.encode('utf-8'),
                    payload,
                    hashlib.sha1
                ).digest()
            ).decode('utf-8')

            # Use constant-time comparison to prevent timing attacks
            return hmac.compare_digest(expected_signature, signature)

        except Exception as e:
            logger.error(f"Error verifying webhook signature: {e}")
            return False

    async def search_projects(
        self,
        query: str,
        page: int = 1,
        per_page: int = 50
    ) -> Dict[str, Any]:
        """
        Search projects by address or name

        Args:
            query: Search query (address, name, etc.)
            page: Page number (1-indexed)
            per_page: Results per page (max 100)

        Returns:
            List of matching projects

        Raises:
            httpx.HTTPError: If API request fails
        """
        url = f"{self.base_url}/projects"
        params = {
            "query": query,
            "page": page,
            "per_page": min(per_page, 100)
        }

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.get(url, headers=self.headers, params=params)
                response.raise_for_status()
                return response.json()

        except httpx.HTTPError as e:
            logger.error(f"Failed to search projects with query '{query}': {e}")
            raise

    async def list_projects(
        self,
        page: int = 1,
        per_page: int = 50
    ) -> Dict[str, Any]:
        """
        List all projects (paginated)

        Args:
            page: Page number (1-indexed)
            per_page: Results per page (max 100)

        Returns:
            Paginated list of projects

        Raises:
            httpx.HTTPError: If API request fails
        """
        url = f"{self.base_url}/projects"
        params = {
            "page": page,
            "per_page": min(per_page, 100)
        }

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.get(url, headers=self.headers, params=params)
                response.raise_for_status()
                return response.json()

        except httpx.HTTPError as e:
            logger.error(f"Failed to list projects: {e}")
            raise

    async def health_check(self) -> bool:
        """
        Check if CompanyCam API is accessible

        Returns:
            True if API is accessible, False otherwise
        """
        if not self.api_key:
            logger.warning("Cannot perform health check: API key not configured")
            return False

        try:
            # Try to get current company info as health check
            url = f"{self.base_url}/company"
            async with httpx.AsyncClient(timeout=10.0) as client:
                response = await client.get(url, headers=self.headers)
                response.raise_for_status()
                logger.info("CompanyCam API health check passed")
                return True

        except Exception as e:
            logger.error(f"CompanyCam API health check failed: {e}")
            return False
