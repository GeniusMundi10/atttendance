-- PURPOSE: Signal open screens when work-from-home or field-work requests and credits change.
CREATE TRIGGER elt_live_changed AFTER INSERT OR UPDATE OR DELETE ON attendance_field_requests FOR EACH ROW EXECUTE FUNCTION elt_live.changed('field');
CREATE TRIGGER elt_live_changed AFTER INSERT OR UPDATE OR DELETE ON attendance_field_credits FOR EACH ROW EXECUTE FUNCTION elt_live.changed('field');
