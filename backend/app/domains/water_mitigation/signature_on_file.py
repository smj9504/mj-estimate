"""
WM documents signed with the client's signature on file
(client/client_signatures.py).

The PDF annotator puts the image on the page, as it does a drawn one, so what
arrives here is a finished PDF. This checks that it could be done (the person
confirmed the client allowed it, and the client still has a signature on file)
and says on the claim's activity log who did it, as a rebuild document does.
"""

import logging
from typing import Any, Dict, Optional

from .models import WaterMitigationJob

logger = logging.getLogger(__name__)


def check_use(db: Any, staff: Any, job_id: Any, authorized: bool,
              authorization_text: Optional[str]) -> Dict[str, Any]:
    """Whose signature on file it is and what was confirmed. ValueError says
    why it can't be used."""
    from app.domains.auth.company_scope import can_see_client
    from app.domains.client import client_signatures
    from app.domains.client.client_sync_service import ClientSyncService

    if not authorized:
        raise ValueError("Confirm the client allowed us to use their signature on file")
    job = db.query(WaterMitigationJob).filter(WaterMitigationJob.id == job_id).first()
    client = ClientSyncService(db, staff).find_client(job) if job else None
    if not client or not can_see_client(db, staff, client.id):
        raise ValueError("This job has no client whose signature could be used")
    kept = client_signatures.on_file(db, client.id)
    # Initials alone can be placed too
    mark = kept.get('signature') or kept.get('initial')
    if not mark:
        raise ValueError("This client has no signature on file")
    signer = mark.signer_name or client.display_name or 'The client'
    return {
        'claim_id': job.claim_id,
        'job_id': job.id,
        'signer': signer,
        'authorization_text': (authorization_text or '').strip()
        or f"{signer} allowed us to sign this document with their signature on file.",
    }


def log_use(db: Any, use: Dict[str, Any], title: str, document_id: Any, staff_id: Any) -> None:
    """Added to the caller's transaction, so it's kept only if the document is.
    A job with no claim yet has no activity log; the server's log has it."""
    from app.domains.client import client_signatures
    from app.domains.client.models import ClaimActivity

    if use['claim_id']:
        applied_by = client_signatures.staff_name(db, staff_id) or 'Staff'
        db.add(ClaimActivity(
            claim_id=use['claim_id'],
            activity_type='signed_on_file',
            title=f"{title} signed with {use['signer']}'s signature on file"[:500],
            description=f"{applied_by} applied it. {use['authorization_text']}",
            related_entity_type='wm_job',
            related_entity_id=use['job_id'],
            created_by_id=staff_id,
        ))
    logger.info(f"WM document {document_id} on job {use['job_id']} signed with the signature on file by {staff_id}")
