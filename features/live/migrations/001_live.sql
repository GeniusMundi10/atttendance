-- PURPOSE: Send a data-free {kind} Realtime signal after row changes, and decide who may join each topic.
CREATE SCHEMA IF NOT EXISTS elt_live;
REVOKE ALL ON SCHEMA elt_live FROM PUBLIC;

-- No-op unless Supabase Realtime is present (plain PostgreSQL in tests).
CREATE OR REPLACE FUNCTION elt_live.signal(kind text, employee uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE topic text;
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN RETURN; END IF;
  FOR topic IN
    SELECT 'ops'
    UNION ALL
    SELECT 'user:' || auth_subject FROM access_subject_links WHERE employee_id = employee AND active
  LOOP
    EXECUTE 'SELECT realtime.send($1, $2, $3, true)' USING jsonb_build_object('kind', kind), 'changed', topic;
  END LOOP;
END $$;

-- A failed signal must never fail the business write.
CREATE OR REPLACE FUNCTION elt_live.changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  BEGIN
    PERFORM elt_live.signal(TG_ARGV[0],
      (to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END) ->> 'employee_id')::uuid);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION elt_live.can_join(topic text, uid text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN coalesce(
    topic = 'user:' || uid
    OR (topic = 'ops' AND EXISTS (
      SELECT 1 FROM access_subject_links l
        JOIN access_employees e ON e.id = l.employee_id AND e.active
        JOIN access_operator_roles r ON r.employee_id = e.id AND r.active
       WHERE l.auth_subject = uid AND l.active)),
    false);
END $$;

REVOKE ALL ON FUNCTION elt_live.signal(text, uuid), elt_live.changed(), elt_live.can_join(text, text) FROM PUBLIC;

DO $live$
DECLARE pair text[];
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ['attendance_punches','punch'], ['leave_requests','leave'],
    ['correction_days','correction'], ['correction_requests','correction'],
    ['access_signup_requests','signup'],
    ['kiosk_face_enrollment_requests','face'], ['kiosk_face_registrations','face'],
    ['kiosk_face_reregistration_requests','face'],
    ['employee_documents','document'], ['onboarding_employees','onboarding']]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS elt_live_changed ON %I', pair[1]);
    EXECUTE format('CREATE TRIGGER elt_live_changed AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION elt_live.changed(%L)', pair[1], pair[2]);
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT USAGE ON SCHEMA elt_live TO authenticated;
    GRANT EXECUTE ON FUNCTION elt_live.can_join(text, text) TO authenticated;
    IF to_regclass('realtime.messages') IS NOT NULL AND to_regprocedure('auth.uid()') IS NOT NULL THEN
      EXECUTE 'DROP POLICY IF EXISTS elt_live_join ON realtime.messages';
      EXECUTE $p$CREATE POLICY elt_live_join ON realtime.messages FOR SELECT TO authenticated
        USING (extension = 'broadcast' AND elt_live.can_join(realtime.topic(), (SELECT auth.uid())::text))$p$;
    END IF;
  END IF;
END $live$;
