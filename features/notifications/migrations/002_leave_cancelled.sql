-- PURPOSE: Tell the reporting manager when someone cancels leave that was already approved. The trigger function is 001's with that one branch added.
ALTER TABLE notifications DROP CONSTRAINT notifications_event_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_event_check CHECK (event IN ('REQUEST','APPROVED','REJECTED','CHANGED','CANCELLED'));

/* Arguments: topic ('' = from the row's kind), and the SQL of the id that groups the days of one request. */
CREATE OR REPLACE FUNCTION notification_request_changed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE n jsonb := to_jsonb(NEW); o jsonb; person uuid := NEW.employee_id; reviewer uuid; still boolean;
  topic text := CASE WHEN TG_ARGV[0] = '' THEN lower(to_jsonb(NEW) ->> 'kind') ELSE TG_ARGV[0] END;
  source uuid; was uuid;
BEGIN
  source := coalesce(n ->> 'batch_id', n ->> 'request_id', n ->> 'id')::uuid;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'PENDING' THEN
      FOR reviewer IN SELECT e.id FROM access_employees e WHERE e.active AND e.company = access_company_of(person) AND access_reviews(e.id, person) LOOP
        PERFORM notification_add(reviewer, person, topic, 'REQUEST', source, NEW.work_date);
      END LOOP;
    ELSIF NEW.status = 'APPROVED' THEN PERFORM notification_add(person, person, topic, 'APPROVED', source, NEW.work_date);
    END IF;
    RETURN NULL;
  END IF;
  o := to_jsonb(OLD);
  IF OLD.status <> NEW.status AND NEW.status IN ('APPROVED','REJECTED') THEN
    PERFORM notification_add(person, person, topic, NEW.status, source, NEW.work_date);
  ELSIF topic = 'leave' AND OLD.status = 'APPROVED' AND NEW.status = 'CANCELLED' THEN
    FOR reviewer IN SELECT e.id FROM access_employees e WHERE e.active AND e.company = access_company_of(person) AND access_reviews(e.id, person) LOOP
      PERFORM notification_add(reviewer, person, topic, 'CANCELLED', source, NEW.work_date);
    END LOOP;
  ELSIF OLD.status = NEW.status AND NEW.status = 'APPROVED' AND (o ->> 'leave_type' IS DISTINCT FROM n ->> 'leave_type'
      OR o ->> 'proposed_in_at' IS DISTINCT FROM n ->> 'proposed_in_at' OR o ->> 'proposed_out_at' IS DISTINCT FROM n ->> 'proposed_out_at') THEN
    PERFORM notification_add(person, person, topic, 'CHANGED', source, NEW.work_date);
  END IF;
  -- Nothing of the request waits any more: the reviewer's message has done its job.
  IF OLD.status = 'PENDING' AND NEW.status <> 'PENDING' THEN
    was := coalesce(o ->> 'batch_id', o ->> 'request_id', o ->> 'id')::uuid;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE status = ''PENDING'' AND %s = $1)', TG_TABLE_NAME, TG_ARGV[1]) INTO still USING was;
    IF NOT still THEN UPDATE notifications SET read_at = clock_timestamp() WHERE notifications.source = was AND notifications.event = 'REQUEST' AND read_at IS NULL; END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notification skipped (%)', SQLSTATE; -- a message must never stop the request itself
  RETURN NULL;
END $$;
