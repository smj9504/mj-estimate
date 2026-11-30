"""
Estimate domain service with comprehensive business logic and validation.
"""

import json
import logging
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Dict, List, Optional

from sqlalchemy import func, select, text

from app.common.base_service import TransactionalService
from app.common.utils.deposit import deposit_from_schedule
from app.common.utils.document_copy import column_values, dates_from_today, first_free_number
from app.common.utils.money import line_amount
from app.core.database_factory import get_database
from app.core.interfaces import DatabaseProvider
from app.domains.estimate.repository import get_estimate_repository

logger = logging.getLogger(__name__)


def stored_adjustments(value) -> List[Dict[str, Any]]:
    """An estimate's saved adjustments, in the order they apply.

    Old rows may hold null, a JSON string, or an entry without a name; none of
    those may stop the estimate from opening."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except json.JSONDecodeError:
            return []
    if not isinstance(value, list):
        return []
    adjustments = []
    for index, adj in enumerate(value):
        if not isinstance(adj, dict):
            continue
        adjustments.append({
            **adj,
            'name': adj.get('name') or '',
            'percentage': adj.get('percentage') or 0,
            'type': adj.get('type') or 'add',
            'order': adj.get('order') or index + 1,
        })
    return sorted(adjustments, key=lambda adj: adj['order'])


class EstimateService(TransactionalService[Dict[str, Any], str]):
    """
    Service for estimate-related business operations.
    Provides comprehensive CRUD operations with validation and business logic.
    """
    
    def __init__(self, database: DatabaseProvider = None):
        super().__init__(database)
    
    def get_repository(self):
        """Get the estimate repository"""
        pass
    
    def _get_repository_instance(self, session):
        """Get estimate repository instance with the given session"""
        return get_estimate_repository(session)
    
    def get_all(self,
                filters: Optional[Dict[str, Any]] = None,
                order_by: Optional[str] = None,
                limit: Optional[int] = None,
                offset: Optional[int] = None,
                scope: Any = None) -> List[Dict[str, Any]]:
        """Get estimates; scope is an extra SQL condition (which ones the caller may see)"""
        if scope is None:
            return super().get_all(filters=filters, order_by=order_by, limit=limit, offset=offset)
        session = self.database.get_readonly_session()
        try:
            repository = self._get_repository_instance(session)
            return repository.get_all(filters=filters, order_by=order_by, limit=limit, offset=offset, scope=scope)
        finally:
            session.close()
    
    def get_by_estimate_number(self, estimate_number: str) -> Optional[Dict[str, Any]]:
        """
        Get estimate by estimate number.
        
        Args:
            estimate_number: Estimate number
            
        Returns:
            Estimate dictionary or None if not found
        """
        try:
            with self.database.get_session() as session:
                repository = self._get_repository_instance(session)
                return repository.get_by_estimate_number(estimate_number)
        except Exception as e:
            logger.error(f"Error getting estimate by number: {e}")
            raise
    
    def get_estimates_by_status(self, status: str) -> List[Dict[str, Any]]:
        """
        Get estimates by status.
        
        Args:
            status: Estimate status
            
        Returns:
            List of estimate dictionaries
        """
        try:
            with self.database.get_session() as session:
                repository = self._get_repository_instance(session)
                return repository.get_estimates_by_status(status)
        except Exception as e:
            logger.error(f"Error getting estimates by status: {e}")
            raise
    
    def get_estimates_by_company(self, company_id: str) -> List[Dict[str, Any]]:
        """
        Get estimates for a specific company.
        
        Args:
            company_id: Company ID
            
        Returns:
            List of estimate dictionaries
        """
        try:
            with self.database.get_session() as session:
                repository = self._get_repository_instance(session)
                return repository.get_estimates_by_company(company_id)
        except Exception as e:
            logger.error(f"Error getting estimates by company: {e}")
            raise
    
    def get_estimates_by_date_range(self, 
                                   start_date: date, 
                                   end_date: date) -> List[Dict[str, Any]]:
        """
        Get estimates within a date range.
        
        Args:
            start_date: Start date
            end_date: End date
            
        Returns:
            List of estimate dictionaries
        """
        try:
            with self.database.get_session() as session:
                repository = self._get_repository_instance(session)
                return repository.get_estimates_by_date_range(start_date, end_date)
        except Exception as e:
            logger.error(f"Error getting estimates by date range: {e}")
            raise
    
    def get_expired_estimates(self) -> List[Dict[str, Any]]:
        """
        Get expired estimates.
        
        Returns:
            List of expired estimate dictionaries
        """
        try:
            with self.database.get_session() as session:
                repository = self._get_repository_instance(session)
                return repository.get_expired_estimates()
        except Exception as e:
            logger.error(f"Error getting expired estimates: {e}")
            raise
    
    def search_estimates(self, search_term: str) -> List[Dict[str, Any]]:
        """
        Search estimates by various fields.
        
        Args:
            search_term: Text to search for
            
        Returns:
            List of matching estimate dictionaries
        """
        try:
            with self.database.get_session() as session:
                repository = self._get_repository_instance(session)
                return repository.search_estimates(search_term)
        except Exception as e:
            logger.error(f"Error searching estimates: {e}")
            raise
    
    def get_with_items(self, estimate_id: str) -> Optional[Dict[str, Any]]:
        """
        Get estimate with its items.
        
        Args:
            estimate_id: Estimate ID
            
        Returns:
            Estimate dictionary with items or None if not found
        """
        try:
            with self.database.get_session() as session:
                repository = self._get_repository_instance(session)
                return repository.get_with_items(estimate_id)
        except Exception as e:
            logger.error(f"Error getting estimate with items: {e}")
            raise
    
    def get_insurance_estimates(self, scope: Any = None) -> List[Dict[str, Any]]:
        """
        Get estimates that have insurance-specific data.
        
        Args:
            scope: Extra SQL condition (which estimates the caller may see)

        Returns:
            List of insurance estimate dictionaries
        """
        try:
            with self.database.get_session() as session:
                repository = self._get_repository_instance(session)
                if scope is None:
                    return repository.get_insurance_estimates()
                return repository.get_insurance_estimates(scope=scope)
        except Exception as e:
            logger.error(f"Error getting insurance estimates: {e}")
            raise
    
    def duplicate(
        self,
        estimate_id: str,
        owner_id: Optional[str] = None,
        keep_dates: bool = False,
    ) -> Optional[Dict[str, Any]]:
        """
        Copy a saved estimate and its items into a new draft.

        Args:
            estimate_id: ID of the estimate to duplicate
            owner_id: Who owns the copy (defaults to the original's owner)
            keep_dates: Keep the original's dates; otherwise the copy is dated
                today, valid for as long as the original was

        Returns:
            Newly created estimate dictionary with items, or None if the
            source estimate does not exist
        """
        from app.domains.estimate.models import Estimate, EstimateItem

        try:
            with self.database.get_session() as session:
                original = session.query(Estimate).filter(Estimate.id == estimate_id).first()
                if not original:
                    return None

                company_id = str(original.company_id) if original.company_id else None
                number = self.generate_estimate_number(company_id, original.estimate_type)['estimate_number']

                values = column_values(original)
                values.update(
                    estimate_number=first_free_number(session, Estimate.estimate_number, number),
                    status='draft',
                    version=1,
                    is_latest=True,
                )
                if not keep_dates:
                    values['estimate_date'], values['valid_until'] = dates_from_today(
                        original.estimate_date, original.valid_until
                    )
                if owner_id:
                    values['owner_id'] = owner_id

                copy = Estimate(**values)
                copy.items = [
                    EstimateItem(**column_values(item, leave_out=['estimate_id']))
                    for item in sorted(original.items, key=lambda item: item.order_index or 0)
                ]
                session.add(copy)
                session.flush()
                copy_id = str(copy.id)

            return self.get_with_items(copy_id)
        except Exception as e:
            logger.error(f"Error duplicating estimate {estimate_id}: {e}")
            raise

    def create_with_items(self, estimate_data: Dict[str, Any]) -> Dict[str, Any]:
        """
        Create estimate with items in a single transaction.
        
        Args:
            estimate_data: Estimate data including items and room data
            
        Returns:
            Created estimate dictionary with items
        """
        def _create_operation(session_or_uow, data):
            repository = self._get_repository_instance(session_or_uow)
            return repository.create_with_items(data)
        
        # Validate data
        validated_data = self._validate_create_data(estimate_data)
        
        # Generate estimate number if not provided
        if not validated_data.get('estimate_number'):
            validated_data['estimate_number'] = self._generate_estimate_number()
        
        return self.execute_in_transaction(_create_operation, validated_data)
    
    def update_with_items(self, estimate_id: str, estimate_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """
        Update estimate with items.

        Args:
            estimate_id: Estimate ID
            estimate_data: Updated estimate data including items

        Returns:
            Updated estimate dictionary with items
        """
        logger.info(f"=== SERVICE update_with_items START ===")
        logger.info(f"Estimate ID: {estimate_id}")
        logger.info(f"Input data keys: {list(estimate_data.keys())}")
        logger.info(f"Input loss_date: {estimate_data.get('loss_date')}")
        logger.info(f"Input client_name: {estimate_data.get('client_name')}")

        def _update_operation(session, estimate_id, data):
            logger.info(f"=== _update_operation START ===")
            logger.info(f"Data keys in _update_operation: {list(data.keys())}")
            logger.info(f"loss_date in _update_operation: {data.get('loss_date')}")
            logger.info(f"client_name in _update_operation: {data.get('client_name')}")

            repository = self._get_repository_instance(session)

            # Extract items and room_data (keep items in data for update_with_items)
            items_data = data.get('items', [])
            room_data = data.get('room_data')

            # Convert room_data to JSON string if it's a dict
            if isinstance(room_data, dict):
                data['room_data'] = json.dumps(room_data)

            logger.info(f"Final data before repository.update_with_items: {list(data.keys())}")
            logger.info(f"Final loss_date before repository.update_with_items: {data.get('loss_date')}")
            logger.info(f"Final client_name before repository.update_with_items: {data.get('client_name')}")

            # Use update_with_items if repository has it, otherwise fall back to update
            if hasattr(repository, 'update_with_items'):
                updated_estimate = repository.update_with_items(estimate_id, data)
            else:
                # Fallback to old method
                items_data = data.pop('items', [])
                updated_estimate = repository.update(estimate_id, data)
                if not updated_estimate:
                    return None
                
                # Update items manually
                from app.domains.estimate.models import EstimateItem
                repository.db_session.query(EstimateItem).filter(EstimateItem.estimate_id == estimate_id).delete()
                
                for idx, item_data in enumerate(items_data):
                    item_data['estimate_id'] = estimate_id
                    item_data['order_index'] = idx
                    quantity = float(item_data.get('quantity', 1))
                    rate = float(item_data.get('rate', 0))
                    item_data['amount'] = float(line_amount(quantity, rate))

                    item_entity = EstimateItem(**item_data)
                    repository.db_session.add(item_entity)
                
                updated_estimate = repository.get_with_items(estimate_id)
            
            return updated_estimate
        
        validated_data = self._validate_update_data(estimate_data)
        
        return self.execute_in_transaction(_update_operation, estimate_id, validated_data)
    
    def accept_estimate(self, estimate_id: str) -> Optional[Dict[str, Any]]:
        """
        Mark estimate as accepted.
        
        Args:
            estimate_id: Estimate ID
            
        Returns:
            Updated estimate dictionary
        """
        return self.update(estimate_id, {'status': 'accepted'})
    
    def reject_estimate(self, estimate_id: str, reason: str = None) -> Optional[Dict[str, Any]]:
        """
        Mark estimate as rejected.
        
        Args:
            estimate_id: Estimate ID
            reason: Optional rejection reason
            
        Returns:
            Updated estimate dictionary
        """
        update_data = {'status': 'rejected'}
        if reason:
            update_data['rejection_reason'] = reason
        
        return self.update(estimate_id, update_data)
    
    def convert_to_invoice(self, estimate_id: str, owner_id: Optional[str] = None) -> Dict[str, Any]:
        """
        Convert estimate to invoice.

        Args:
            estimate_id: Estimate ID
            owner_id: Who owns the invoice (defaults to the estimate's owner)

        Returns:
            Created invoice dictionary
        """
        try:
            estimate = self.get_with_items(estimate_id)
            if not estimate:
                raise ValueError(f"Estimate {estimate_id} not found")
            
            # Import here to avoid circular imports
            from app.domains.invoice.service import InvoiceService
            
            invoice_service = InvoiceService(self.database)
            
            # Convert estimate data to invoice data
            from datetime import datetime, timedelta
            today = datetime.utcnow().date()
            due_date = today + timedelta(days=30)  # Default 30 days payment term

            # Explicitly convert items to ensure all fields including note are preserved
            estimate_items = estimate.get('items', [])
            invoice_items = []
            for item in estimate_items:
                invoice_item = {
                    'name': item.get('name'),
                    # An estimate item may have only a name; an invoice item needs this
                    'description': item.get('description') or item.get('name') or 'Item',
                    'note': item.get('note'),  # Explicitly include note field
                    'quantity': item.get('quantity', 1),
                    'unit': item.get('unit', 'ea'),
                    'rate': item.get('rate', 0),
                    'amount': item.get('amount', 0),
                    'taxable': item.get('taxable', True),
                    'tax_rate': item.get('tax_rate', 0),
                    'tax_amount': item.get('tax_amount', 0),
                    'line_item_id': item.get('line_item_id'),
                    'is_custom_override': item.get('is_custom_override', False),
                    'override_values': item.get('override_values'),
                    'primary_group': item.get('primary_group'),
                    'secondary_group': item.get('secondary_group'),
                    'sort_order': item.get('sort_order', 0),
                    'order_index': item.get('order_index', 0),
                }
                invoice_items.append(invoice_item)

            logger.info(f"Converting estimate to invoice: {len(invoice_items)} items, notes included: {sum(1 for i in invoice_items if i.get('note'))}")

            # Carry section metadata (including lump-sum flag/amount) through
            # to the invoice, converting field names from the estimate's
            # snake_case convention (is_lump_sum) to the invoice's camelCase
            # convention (isLumpSum) so InvoiceService.calculate_totals()
            # recognizes lump-sum sections on the created invoice.
            estimate_sections = estimate.get('sections_data') or []
            invoice_sections_data = [
                {
                    'id': s.get('id'),
                    'title': s.get('title'),
                    'showSubtotal': s.get('show_subtotal', True),
                    'isLumpSum': s.get('is_lump_sum', False),
                    'lumpSumAmount': s.get('lump_sum_amount'),
                    'taxable': s.get('taxable', True),
                }
                for s in estimate_sections
            ] if estimate_sections else None

            invoice_data = {
                'company_id': estimate.get('company_id'),
                'owner_id': owner_id or estimate.get('owner_id'),
                'client_name': estimate.get('client_name'),
                'client_address': estimate.get('client_address'),
                'client_city': estimate.get('client_city'),
                'client_state': estimate.get('client_state'),
                'client_zipcode': estimate.get('client_zipcode'),
                'client_phone': estimate.get('client_phone'),
                'client_email': estimate.get('client_email'),
                'invoice_date': today.isoformat(),
                'due_date': due_date.isoformat(),
                # InvoiceService works the total out from these, so all that
                # the estimate's total is made of must come along
                'adjustments': [
                    {key: adj[key] for key in ('name', 'percentage', 'type', 'order')}
                    for adj in stored_adjustments(estimate.get('adjustments'))
                ],
                'op_percent': estimate.get('op_percent'),
                'tax_method': estimate.get('tax_method'),
                'tax_rate': estimate.get('tax_rate'),
                'tax_amount': estimate.get('tax_amount'),
                'discount_amount': estimate.get('discount_amount'),
                'items': invoice_items,
                'sections_data': invoice_sections_data,
                # Document-level lump sum must carry over too, otherwise a
                # lump-sum estimate becomes a normal itemized invoice.
                'is_lump_sum_document': estimate.get('is_lump_sum_document', False),
                'lump_sum_document_amount': estimate.get('lump_sum_document_amount'),
                'deposit': deposit_from_schedule(estimate.get('payment_schedule')),
                'summary_blocks': estimate.get('summary_blocks'),
            }
            
            # Create invoice
            invoice = invoice_service.create_with_items(invoice_data)
            
            # Update estimate status
            self.update(estimate_id, {'status': 'converted'})
            
            return invoice
            
        except Exception as e:
            logger.error(f"Error converting estimate to invoice: {e}")
            raise
    
    def calculate_totals(self, items: List[Dict[str, Any]], op_percent: float = 0, tax_method: str = 'percentage', tax_rate: float = 0, tax_amount: float = 0, adjustments: Optional[List[Dict[str, Any]]] = None, sections: Optional[List[Dict[str, Any]]] = None, is_lump_sum_document: bool = False, lump_sum_document_amount: Optional[float] = None) -> Dict[str, Any]:
        """
        Calculate estimate totals based on items with O&P and tax calculations.

        Args:
            items: List of estimate items
            op_percent: O&P percentage
            tax_method: Tax method ('percentage' or 'specific')
            tax_rate: Tax rate percentage (used when tax_method is 'percentage')
            tax_amount: Specific tax amount (used when tax_method is 'specific')
            sections: Optional section metadata list. Sections with is_lump_sum=True
                contribute their lump_sum_amount to the subtotal instead of the sum
                of their items' quantity*rate. Items belonging to a lump-sum section
                (matched via primary_group == section title) are excluded from item
                summation but are NOT removed from the items list itself.
            is_lump_sum_document: When True, the whole document is a lump sum -
                item quantity*rate is not used at all; subtotal/total_amount are
                taken directly from lump_sum_document_amount.
            lump_sum_document_amount: The lump sum amount for the whole document,
                used only when is_lump_sum_document is True.

        Returns:
            Dictionary with calculated totals
        """
        if is_lump_sum_document:
            amount = Decimal(str(lump_sum_document_amount or 0))
            return {
                'subtotal': float(amount),
                'adjustments': [],
                'op_percent': 0.0,
                'op_amount': 0.0,
                'tax_method': tax_method,
                'tax_rate': 0.0,
                'tax_amount': 0.0,
                'depreciation_amount': 0.0,
                'rcv_amount': float(amount),
                'acv_amount': float(amount),
                'total_amount': float(amount)
            }

        try:
            # Sections flagged as lump-sum: their items are excluded from the
            # quantity*rate summation below, and their lump_sum_amount is added
            # to the subtotal once instead. When `sections` is None/empty this
            # dict is empty and behavior is identical to before this feature.
            lump_sum_sections = {
                s.get('title'): s for s in (sections or []) if s.get('is_lump_sum')
            }

            subtotal = Decimal('0')
            total_item_tax = Decimal('0')
            total_depreciation = Decimal('0')

            for item in items:
                if item.get('primary_group') in lump_sum_sections:
                    continue

                item_tax_rate = Decimal(str(item.get('tax_rate', 0)))
                depreciation_rate = Decimal(str(item.get('depreciation_rate', 0)))

                item_amount = line_amount(item.get('quantity', 1), item.get('rate', 0))
                item_tax = item_amount * (item_tax_rate / 100)
                item_depreciation = item_amount * (depreciation_rate / 100)

                subtotal += item_amount
                total_item_tax += item_tax
                total_depreciation += item_depreciation

            for section in lump_sum_sections.values():
                subtotal += Decimal(str(section.get('lump_sum_amount', 0) or 0))

            # Apply adjustments in order (new flexible system)
            current_subtotal = subtotal
            calculated_adjustments = []
            
            if adjustments:
                # Sort adjustments by order
                sorted_adjustments = sorted(adjustments, key=lambda x: x.get('order', 999))
                
                for adj in sorted_adjustments:
                    percentage = Decimal(str(adj.get('percentage', 0)))
                    adj_type = adj.get('type', 'add')
                    adj_name = adj.get('name', 'Adjustment')
                    
                    # Calculate adjustment amount based on current subtotal
                    adj_amount = current_subtotal * (abs(percentage) / 100)
                    
                    # Apply adjustment based on type
                    if adj_type == 'subtract' or percentage < 0:
                        current_subtotal -= adj_amount
                    else:
                        current_subtotal += adj_amount
                    
                    calculated_adjustments.append({
                        'name': adj_name,
                        'percentage': float(percentage),
                        'type': adj_type,
                        'order': adj.get('order', 999),
                        'amount': float(adj_amount)
                    })
            
            # Backward compatibility: apply op_percent if provided and no adjustments
            op_amount = Decimal('0')
            
            if not adjustments or len(adjustments) == 0:
                # Use legacy op_percent
                if op_percent:
                    op_amount = subtotal * (Decimal(str(op_percent)) / 100)
                    current_subtotal = subtotal + op_amount
            else:
                # Calculate op_amount for display (even if not used in calculation)
                op_amount = subtotal * (Decimal(str(op_percent)) / 100)

            # Calculate tax based on method on adjusted subtotal
            if tax_method == 'percentage':
                # Calculate tax on taxable items only + proportional O&P
                taxable_amount = Decimal('0')
                for item in items:
                    if item.get('primary_group') in lump_sum_sections:
                        continue
                    if item.get('taxable', True):  # Default to taxable if not specified
                        taxable_amount += line_amount(item.get('quantity', 1), item.get('rate', 0))

                for section in lump_sum_sections.values():
                    if section.get('taxable', True):
                        taxable_amount += Decimal(str(section.get('lump_sum_amount', 0) or 0))

                if taxable_amount > 0 and subtotal > 0:
                    taxable_ratio = taxable_amount / subtotal
                    
                    # Apply adjustments proportionally to taxable amount
                    taxable_current = taxable_amount
                    
                    if adjustments and len(adjustments) > 0:
                        for adj in sorted_adjustments:
                            percentage = Decimal(str(adj.get('percentage', 0)))
                            adj_type = adj.get('type', 'add')
                            
                            taxable_adj_amount = taxable_current * (abs(percentage) / 100)
                            
                            if adj_type == 'subtract' or percentage < 0:
                                taxable_current -= taxable_adj_amount
                            else:
                                taxable_current += taxable_adj_amount
                    else:
                        # Legacy: apply op_percent proportionally
                        taxable_op_amount = taxable_amount * (Decimal(str(op_percent)) / 100)
                        taxable_current = taxable_amount + taxable_op_amount
                    
                    # Calculate tax on taxable adjusted amount
                    calculated_tax_amount = taxable_current * (Decimal(str(tax_rate)) / 100)
                else:
                    calculated_tax_amount = Decimal('0')
            else:
                # Use specific tax amount
                calculated_tax_amount = Decimal(str(tax_amount))

            # Apply discount for backward compatibility (only if no adjustments)
            discount = Decimal('0')
            if not adjustments or len(adjustments) == 0:
                discount = Decimal(str(items[0].get('discount_amount', 0) if items else 0))
                current_subtotal -= discount
            
            rcv_amount = current_subtotal + calculated_tax_amount  # Replacement Cost Value
            acv_amount = rcv_amount - total_depreciation  # Actual Cash Value

            return {
                'subtotal': float(current_subtotal),
                'adjustments': calculated_adjustments,
                'op_percent': float(op_percent),  # For backward compatibility
                'op_amount': float(op_amount),  # For backward compatibility
                'tax_method': tax_method,
                'tax_rate': float(tax_rate) if tax_method == 'percentage' else 0,
                'tax_amount': float(calculated_tax_amount),
                'depreciation_amount': float(total_depreciation),
                'rcv_amount': float(rcv_amount),
                'acv_amount': float(acv_amount),
                'total_amount': float(rcv_amount)  # Use RCV as total
            }

        except Exception as e:
            logger.error(f"Error calculating estimate totals: {e}")
            raise
    
    def get_estimate_summary(self) -> Dict[str, Any]:
        """
        Get comprehensive estimate summary statistics.
        
        Returns:
            Dictionary with estimate statistics
        """
        try:
            all_estimates = self.get_all()
            
            # Group by status
            status_counts = {}
            status_amounts = {}
            
            for estimate in all_estimates:
                status = estimate.get('status', 'unknown')
                amount = float(estimate.get('total_amount', 0))
                
                status_counts[status] = status_counts.get(status, 0) + 1
                status_amounts[status] = status_amounts.get(status, 0) + amount
            
            # Calculate expired
            expired_estimates = self.get_expired_estimates()
            expired_amount = sum(float(est.get('total_amount', 0)) for est in expired_estimates)
            
            # Insurance estimates
            insurance_estimates = self.get_insurance_estimates()
            insurance_amount = sum(float(est.get('total_amount', 0)) for est in insurance_estimates)
            
            # Calculate totals
            total_amount = sum(float(est.get('total_amount', 0)) for est in all_estimates)
            accepted_amount = status_amounts.get('accepted', 0)
            
            return {
                'total_estimates': len(all_estimates),
                'total_amount': total_amount,
                'accepted_amount': accepted_amount,
                'expired_count': len(expired_estimates),
                'expired_amount': expired_amount,
                'insurance_count': len(insurance_estimates),
                'insurance_amount': insurance_amount,
                'status_counts': status_counts,
                'status_amounts': status_amounts,
                'average_estimate_amount': total_amount / len(all_estimates) if all_estimates else 0,
                'acceptance_rate': (status_counts.get('accepted', 0) / len(all_estimates) * 100) if all_estimates else 0
            }
            
        except Exception as e:
            logger.error(f"Error getting estimate summary: {e}")
            raise
    
    def generate_estimate_number(self, company_id: Optional[str] = None, estimate_type: Optional[str] = None) -> Dict[str, Any]:
        """
        Generate next estimate number with metadata.

        Args:
            company_id: Optional company ID for company-specific numbering
            estimate_type: Optional estimate type (insurance, standard, etc.)

        Returns:
            Dictionary with estimate_number, sequence, company_prefix, and year
        """
        try:
            now = datetime.utcnow()
            year = str(now.year)

            # Build prefix based on company and type
            prefix_parts = ["EST"]
            company_prefix = None

            if company_id:
                # Get company code and name
                with self.database.get_session() as session:
                    from app.domains.company.models import Company

                    company = session.query(Company).filter(Company.id == company_id).first()
                    if company:
                        # Use company_code if available, otherwise first 3 chars of name
                        if company.company_code:
                            company_prefix = company.company_code.upper()
                        else:
                            company_prefix = company.name[:3].upper() if company.name else "UNK"
                        prefix_parts.append(company_prefix)

            if estimate_type and estimate_type != "standard":
                # Add type suffix (e.g., INS for insurance)
                type_suffix = estimate_type[:3].upper()
                prefix_parts.append(type_suffix)

            prefix_parts.append(year)
            prefix = "-".join(prefix_parts)

            # Count existing estimates for this company in current year
            sequence = 1
            if company_id:
                with self.database.get_session() as session:
                    # Count estimates for this specific company in the current year
                    from sqlalchemy import extract

                    from app.domains.estimate.models import Estimate

                    count = session.query(func.count(Estimate.id)).filter(
                        Estimate.company_id == company_id,
                        extract('year', Estimate.estimate_date) == int(year)
                    ).scalar()

                    if count:
                        sequence = count + 1
            else:
                # If no company, count all estimates with this prefix
                existing_estimates = self.get_all(
                    filters={'estimate_number__startswith': prefix}
                )
                sequence = len(existing_estimates) + 1

            # Generate final estimate number
            estimate_number = f"{prefix}-{sequence:04d}"

            logger.info(f"Generated estimate number: {estimate_number} (company_id: {company_id}, sequence: {sequence})")

            return {
                'estimate_number': estimate_number,
                'sequence': sequence,
                'company_prefix': company_prefix,
                'year': year
            }
            
        except Exception as e:
            logger.error(f"Error generating estimate number: {e}")
            # Fallback to simple timestamp-based number
            timestamp = int(now.timestamp())
            fallback_number = f"EST-{year}-{timestamp % 10000:04d}"
            
            return {
                'estimate_number': fallback_number,
                'sequence': timestamp % 10000,
                'company_prefix': None,
                'year': year
            }
    
    def _generate_estimate_number(self) -> str:
        """Generate unique estimate number"""
        try:
            # Get current year and month
            now = datetime.utcnow()
            prefix = f"EST-{now.year}{now.month:02d}"
            
            # Get existing estimates for this month
            existing_estimates = self.get_all(
                filters={'estimate_number__startswith': prefix}
            )
            
            # Find the next sequence number
            sequence = len(existing_estimates) + 1
            
            return f"{prefix}-{sequence:04d}"
            
        except Exception as e:
            logger.error(f"Error generating estimate number: {e}")
            # Fallback to timestamp-based number
            timestamp = int(datetime.utcnow().timestamp())
            return f"EST-{timestamp}"
    
    def _validate_create_data(self, data: Dict[str, Any]) -> Dict[str, Any]:
        """Validate data for estimate creation"""
        validated_data = data.copy()
        
        # Remove None values
        validated_data = {k: v for k, v in validated_data.items() if v is not None}
        
        # Validate items
        items = validated_data.get('items', [])
        if not items:
            raise ValueError("At least one estimate item is required")
        
        for item in items:
            # Description is optional, can be empty
            # Allow negative rates for discounts/credits
            if float(item.get('quantity', 0)) <= 0:
                raise ValueError("Item quantity must be positive")
        
        # Validate room data if provided
        room_data = validated_data.get('room_data')
        if room_data and not isinstance(room_data, (dict, str)):
            raise ValueError("Room data must be a dictionary or JSON string")
        
        # Calculate totals with adjustments, O&P and tax information
        op_percent = float(validated_data.get('op_percent', 0))
        tax_method = validated_data.get('tax_method', 'percentage')
        tax_rate = float(validated_data.get('tax_rate', 0))
        tax_amount = float(validated_data.get('tax_amount', 0))
        
        # Prepare adjustments if provided
        adjustments_data = None
        if 'adjustments' in validated_data and validated_data['adjustments']:
            adjustments_data = validated_data['adjustments']
            if isinstance(adjustments_data, list):
                # Convert to dict format if needed
                adjustments_data = [
                    adj.dict() if hasattr(adj, 'dict') else adj
                    for adj in adjustments_data
                ]

        # Prepare sections if provided (for lump-sum section support).
        # Normalize Pydantic model instances to plain dicts and write back
        # into validated_data so downstream repository code (which also
        # reads sections_data) doesn't receive raw Pydantic objects.
        sections_data = None
        if validated_data.get('sections_data'):
            sections_data = [
                s.dict() if hasattr(s, 'dict') else s
                for s in validated_data['sections_data']
            ]
            validated_data['sections_data'] = sections_data

        totals = self.calculate_totals(
            items, op_percent, tax_method, tax_rate, tax_amount,
            adjustments=adjustments_data, sections=sections_data,
            is_lump_sum_document=bool(validated_data.get('is_lump_sum_document')),
            lump_sum_document_amount=validated_data.get('lump_sum_document_amount')
        )
        validated_data.update(totals)

        return validated_data

    def _validate_update_data(self, data: Dict[str, Any]) -> Dict[str, Any]:
        """Validate data for estimate update"""
        logger.info(f"=== SERVICE _validate_update_data INPUT ===")
        logger.info(f"Original data keys: {list(data.keys())}")
        logger.info(f"loss_date in original data: {data.get('loss_date')}")
        logger.info(f"client_name in original data: {data.get('client_name')}")

        validated_data = data.copy()

        # Remove None values
        logger.info(f"Before removing None values - loss_date: {validated_data.get('loss_date')}")
        validated_data = {k: v for k, v in validated_data.items() if v is not None}
        logger.info(f"After removing None values - loss_date: {validated_data.get('loss_date')}")
        logger.info(f"After removing None values - client_name: {validated_data.get('client_name')}")
        
        # Remove system fields and ID
        for field in ['created_at', 'updated_at', 'id']:
            validated_data.pop(field, None)
        
        if not validated_data:
            raise ValueError("No valid data provided for update")
        
        # Validate items if provided
        items = validated_data.get('items')
        if items is not None:
            if not items:
                raise ValueError("At least one estimate item is required")
            
            for item in items:
                # Description is optional, can be empty
                # Negative rates are allowed for discounts/credits, as on create
                if float(item.get('quantity', 0)) <= 0:
                    raise ValueError("Item quantity must be positive")

            # Calculate totals with adjustments, O&P and tax information
            op_percent = float(validated_data.get('op_percent', 0))
            tax_method = validated_data.get('tax_method', 'percentage')
            tax_rate = float(validated_data.get('tax_rate', 0))
            tax_amount = float(validated_data.get('tax_amount', 0))
            
            # Prepare adjustments if provided
            adjustments_data = None
            if 'adjustments' in validated_data and validated_data['adjustments']:
                adjustments_data = validated_data['adjustments']
                if isinstance(adjustments_data, list):
                    # Convert to dict format if needed
                    adjustments_data = [
                        adj.dict() if hasattr(adj, 'dict') else adj
                        for adj in adjustments_data
                    ]

            # Prepare sections if provided (for lump-sum section support).
            # Normalize Pydantic model instances to plain dicts and write
            # back into validated_data so downstream repository code (which
            # also reads sections_data) doesn't receive raw Pydantic objects.
            sections_data = None
            if validated_data.get('sections_data'):
                sections_data = [
                    s.dict() if hasattr(s, 'dict') else s
                    for s in validated_data['sections_data']
                ]
                validated_data['sections_data'] = sections_data

            totals = self.calculate_totals(
                items, op_percent, tax_method, tax_rate, tax_amount,
                adjustments=adjustments_data, sections=sections_data,
                is_lump_sum_document=bool(validated_data.get('is_lump_sum_document')),
                lump_sum_document_amount=validated_data.get('lump_sum_document_amount')
            )
            validated_data.update(totals)

        # Validate room data if provided
        room_data = validated_data.get('room_data')
        if room_data and not isinstance(room_data, (dict, str)):
            raise ValueError("Room data must be a dictionary or JSON string")
        
        return validated_data