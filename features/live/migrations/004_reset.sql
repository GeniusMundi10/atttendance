-- PURPOSE: Signal open Admin screens when a password-reset request arrives or is decided.
CREATE TRIGGER elt_live_changed AFTER INSERT OR UPDATE OR DELETE ON access_reset_requests FOR EACH ROW EXECUTE FUNCTION elt_live.changed('reset');
