-- PURPOSE: Index a document's audit trail.
CREATE INDEX IF NOT EXISTS document_audit_document_idx ON document_audit(document_id);
