-- Admin-controlled, audited merging of duplicate parent/guardian profiles.
-- Student records and all student-level finance, attendance and academic data remain unchanged.

BEGIN;

GRANT DELETE ON TABLE public.guardians, public.student_guardians TO authenticated;
GRANT INSERT ON TABLE public.audit_logs TO authenticated;

DROP POLICY IF EXISTS guardians_delete_admin ON public.guardians;
CREATE POLICY guardians_delete_admin
ON public.guardians
FOR DELETE
TO authenticated
USING (
  school_id = (SELECT public.current_school_id())
  AND (SELECT public.current_app_role()) = 'admin'
);

DROP POLICY IF EXISTS student_guardians_delete_admin ON public.student_guardians;
CREATE POLICY student_guardians_delete_admin
ON public.student_guardians
FOR DELETE
TO authenticated
USING (
  school_id = (SELECT public.current_school_id())
  AND (SELECT public.current_app_role()) = 'admin'
);

DROP POLICY IF EXISTS audit_logs_insert_admin ON public.audit_logs;
CREATE POLICY audit_logs_insert_admin
ON public.audit_logs
FOR INSERT
TO authenticated
WITH CHECK (
  school_id = (SELECT public.current_school_id())
  AND (SELECT public.current_app_role()) = 'admin'
  AND actor_user_id = auth.uid()
  AND action = 'Guardian Records Merged'
  AND entity_type = 'guardian'
);

CREATE OR REPLACE FUNCTION public.merge_guardian_records(
  p_keep_guardian_id uuid,
  p_merge_guardian_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_school_id uuid;
  v_ids uuid[];
  v_selected_count integer;
  v_distinct_count integer;
  v_record_count integer;
  v_portal_account_count integer;
  v_keep_user_id uuid;
  v_source public.guardians%ROWTYPE;
  v_link public.student_guardians%ROWTYPE;
  v_existing_link public.student_guardians%ROWTYPE;
  v_phone public.guardian_phone_numbers%ROWTYPE;
  v_source_snapshot jsonb;
  v_target_snapshot jsonb;
  v_source_phone_snapshot jsonb;
  v_source_link_snapshot jsonb;
  v_keep_has_primary boolean;
  v_make_primary boolean;
  v_phone_number text;
  v_primary_phone text;
  v_source_link_count integer;
  v_processed_link_count integer := 0;
  v_merged_count integer := 0;
  v_linked_student_count integer := 0;
  v_phone_count integer := 0;
BEGIN
  IF auth.uid() IS NULL OR public.current_app_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only an active ATIS administrator can merge parent or guardian records';
  END IF;

  v_school_id := public.current_school_id();
  IF v_school_id IS NULL THEN
    RAISE EXCEPTION 'Your account is not linked to an active school';
  END IF;

  IF p_keep_guardian_id IS NULL
     OR p_merge_guardian_ids IS NULL
     OR cardinality(p_merge_guardian_ids) < 1
     OR cardinality(p_merge_guardian_ids) > 9
     OR array_position(p_merge_guardian_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Select between two and ten parent or guardian records';
  END IF;

  IF p_keep_guardian_id = ANY(p_merge_guardian_ids) THEN
    RAISE EXCEPTION 'The retained record must not also be selected as a duplicate';
  END IF;

  SELECT count(*), count(DISTINCT selected_id)
  INTO v_selected_count, v_distinct_count
  FROM unnest(p_merge_guardian_ids) AS selected(selected_id);

  IF v_selected_count <> v_distinct_count THEN
    RAISE EXCEPTION 'A parent or guardian record was selected more than once';
  END IF;

  v_ids := array_append(p_merge_guardian_ids, p_keep_guardian_id);

  PERFORM g.id
  FROM public.guardians g
  WHERE g.school_id = v_school_id
    AND g.id = ANY(v_ids)
  ORDER BY g.id
  FOR UPDATE;

  SELECT count(*)
  INTO v_record_count
  FROM public.guardians g
  WHERE g.school_id = v_school_id
    AND g.id = ANY(v_ids);

  IF v_record_count <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'One or more selected parent records do not belong to your school or no longer exist';
  END IF;

  SELECT count(DISTINCT g.user_id)
  INTO v_portal_account_count
  FROM public.guardians g
  WHERE g.school_id = v_school_id
    AND g.id = ANY(v_ids)
    AND g.user_id IS NOT NULL;

  IF v_portal_account_count > 1 THEN
    RAISE EXCEPTION 'These records have separate parent portal accounts. Resolve the accounts before merging';
  END IF;

  SELECT g.user_id
  INTO v_keep_user_id
  FROM public.guardians g
  WHERE g.school_id = v_school_id
    AND g.id = p_keep_guardian_id;

  FOR v_source IN
    SELECT g.*
    FROM public.guardians g
    WHERE g.school_id = v_school_id
      AND g.id = ANY(p_merge_guardian_ids)
    ORDER BY g.created_at, g.id
    FOR UPDATE
  LOOP
    v_source_snapshot := to_jsonb(v_source);

    SELECT to_jsonb(g)
    INTO v_target_snapshot
    FROM public.guardians g
    WHERE g.school_id = v_school_id
      AND g.id = p_keep_guardian_id
    FOR UPDATE;

    -- Lock the duplicate's child links and phone rows before taking snapshots.
    PERFORM sg.id
    FROM public.student_guardians sg
    WHERE sg.school_id = v_school_id
      AND sg.guardian_id = v_source.id
    ORDER BY sg.student_id
    FOR UPDATE;

    PERFORM p.id
    FROM public.guardian_phone_numbers p
    WHERE p.school_id = v_school_id
      AND p.guardian_id = v_source.id
    ORDER BY p.id
    FOR UPDATE;

    SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.is_primary DESC, p.created_at), '[]'::jsonb)
    INTO v_source_phone_snapshot
    FROM public.guardian_phone_numbers p
    WHERE p.school_id = v_school_id
      AND p.guardian_id = v_source.id;

    SELECT COALESCE(jsonb_agg(to_jsonb(sg) ORDER BY sg.student_id), '[]'::jsonb)
    INTO v_source_link_snapshot
    FROM public.student_guardians sg
    WHERE sg.school_id = v_school_id
      AND sg.guardian_id = v_source.id;

    v_source_link_count := 0;

    -- Repoint each linked student. If the retained guardian is already linked
    -- to that student, consolidate the relationship flags and notes instead.
    FOR v_link IN
      SELECT sg.*
      FROM public.student_guardians sg
      WHERE sg.school_id = v_school_id
        AND sg.guardian_id = v_source.id
      ORDER BY sg.student_id
      FOR UPDATE
    LOOP
      SELECT sg.*
      INTO v_existing_link
      FROM public.student_guardians sg
      WHERE sg.school_id = v_school_id
        AND sg.student_id = v_link.student_id
        AND sg.guardian_id = p_keep_guardian_id
      LIMIT 1
      FOR UPDATE;

      IF FOUND THEN
        UPDATE public.student_guardians sg
        SET
          relation = CASE
            WHEN NULLIF(btrim(sg.relation), '') IS NULL THEN v_link.relation
            WHEN lower(sg.relation) = 'guardian' AND v_link.relation IS NOT NULL THEN v_link.relation
            ELSE sg.relation
          END,
          is_primary_contact = sg.is_primary_contact OR v_link.is_primary_contact,
          authorized_pickup = sg.authorized_pickup OR v_link.authorized_pickup,
          custody_notes = NULLIF(
            concat_ws(
              E'\n\n',
              NULLIF(sg.custody_notes, ''),
              CASE
                WHEN NULLIF(v_link.custody_notes, '') IS NULL
                  OR v_link.custody_notes IS NOT DISTINCT FROM sg.custody_notes
                THEN NULL
                ELSE 'Merged record note: ' || v_link.custody_notes
              END
            ),
            ''
          ),
          updated_at = now()
        WHERE sg.id = v_existing_link.id
          AND sg.school_id = v_school_id;

        DELETE FROM public.student_guardians sg
        WHERE sg.id = v_link.id
          AND sg.school_id = v_school_id;
      ELSE
        UPDATE public.student_guardians sg
        SET guardian_id = p_keep_guardian_id,
            updated_at = now()
        WHERE sg.id = v_link.id
          AND sg.school_id = v_school_id;
      END IF;

      v_source_link_count := v_source_link_count + 1;
      v_processed_link_count := v_processed_link_count + 1;
    END LOOP;

    -- Retain the existing primary phone where possible. If the retained
    -- profile has no primary phone, promote the duplicate's primary number.
    SELECT EXISTS (
      SELECT 1
      FROM public.guardian_phone_numbers p
      WHERE p.school_id = v_school_id
        AND p.guardian_id = p_keep_guardian_id
        AND p.is_primary
    )
    INTO v_keep_has_primary;

    v_phone_number := public.normalize_ghana_phone((
      SELECT g.mobile
      FROM public.guardians g
      WHERE g.school_id = v_school_id
        AND g.id = p_keep_guardian_id
    ));

    IF v_phone_number IS NOT NULL AND NOT v_keep_has_primary THEN
      INSERT INTO public.guardian_phone_numbers (
        school_id, guardian_id, phone_number, label, is_primary
      )
      VALUES (
        v_school_id, p_keep_guardian_id, v_phone_number, 'Primary', true
      )
      ON CONFLICT (guardian_id, phone_number) DO UPDATE
      SET
        label = CASE
          WHEN public.guardian_phone_numbers.label IN ('', 'Mobile')
            THEN EXCLUDED.label
          ELSE public.guardian_phone_numbers.label
        END,
        is_primary = public.guardian_phone_numbers.is_primary OR EXCLUDED.is_primary,
        updated_at = now();

      v_keep_has_primary := true;
    END IF;

    FOR v_phone IN
      SELECT p.*
      FROM public.guardian_phone_numbers p
      WHERE p.school_id = v_school_id
        AND p.guardian_id = v_source.id
      ORDER BY p.is_primary DESC, p.created_at, p.id
      FOR UPDATE
    LOOP
      v_make_primary := v_phone.is_primary AND NOT v_keep_has_primary;
      IF v_make_primary THEN
        v_keep_has_primary := true;
      END IF;

      INSERT INTO public.guardian_phone_numbers (
        school_id, guardian_id, phone_number, label, is_primary
      )
      VALUES (
        v_school_id,
        p_keep_guardian_id,
        v_phone.phone_number,
        CASE
          WHEN v_make_primary THEN 'Primary'
          WHEN v_phone.is_primary THEN 'Alternative'
          ELSE v_phone.label
        END,
        v_make_primary
      )
      ON CONFLICT (guardian_id, phone_number) DO UPDATE
      SET
        label = CASE
          WHEN public.guardian_phone_numbers.label IN ('', 'Mobile')
            THEN EXCLUDED.label
          ELSE public.guardian_phone_numbers.label
        END,
        is_primary = public.guardian_phone_numbers.is_primary OR EXCLUDED.is_primary,
        updated_at = now();
    END LOOP;

    -- Older records may have a valid mobile value without a separate phone row.
    v_phone_number := public.normalize_ghana_phone(v_source.mobile);
    IF v_phone_number IS NOT NULL THEN
      v_make_primary := NOT v_keep_has_primary;
      IF v_make_primary THEN
        v_keep_has_primary := true;
      END IF;

      INSERT INTO public.guardian_phone_numbers (
        school_id, guardian_id, phone_number, label, is_primary
      )
      VALUES (
        v_school_id,
        p_keep_guardian_id,
        v_phone_number,
        CASE WHEN v_make_primary THEN 'Primary' ELSE 'Alternative' END,
        v_make_primary
      )
      ON CONFLICT (guardian_id, phone_number) DO UPDATE
      SET
        label = CASE
          WHEN public.guardian_phone_numbers.label IN ('', 'Mobile')
            THEN EXCLUDED.label
          ELSE public.guardian_phone_numbers.label
        END,
        is_primary = public.guardian_phone_numbers.is_primary OR EXCLUDED.is_primary,
        updated_at = now();
    END IF;

    -- Move a single existing parent login to the retained profile. Two
    -- different portal accounts are blocked above rather than silently merged.
    IF v_source.user_id IS NOT NULL AND v_keep_user_id IS NULL THEN
      UPDATE public.guardians
      SET user_id = NULL
      WHERE school_id = v_school_id
        AND id = v_source.id;

      UPDATE public.guardians
      SET user_id = v_source.user_id
      WHERE school_id = v_school_id
        AND id = p_keep_guardian_id;

      v_keep_user_id := v_source.user_id;
    END IF;

    -- Email is unique per school. Move it only when the retained profile has
    -- no email, clearing the duplicate first to respect the unique index.
    IF v_source.email IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
         FROM public.guardians g
         WHERE g.school_id = v_school_id
           AND g.id = p_keep_guardian_id
           AND NULLIF(g.email::text, '') IS NOT NULL
       ) THEN
      UPDATE public.guardians
      SET email = NULL
      WHERE school_id = v_school_id
        AND id = v_source.id;

      UPDATE public.guardians
      SET email = v_source.email
      WHERE school_id = v_school_id
        AND id = p_keep_guardian_id;
    END IF;

    -- Fill blank profile fields from the duplicate without overwriting
    -- information already held by the selected retained record.
    UPDATE public.guardians g
    SET
      whatsapp_number = COALESCE(NULLIF(g.whatsapp_number, ''), v_source.whatsapp_number),
      occupation = COALESCE(NULLIF(g.occupation, ''), v_source.occupation),
      address = COALESCE(NULLIF(g.address, ''), v_source.address),
      city = COALESCE(NULLIF(g.city, ''), v_source.city),
      country = COALESCE(NULLIF(g.country, ''), v_source.country),
      nationality = COALESCE(NULLIF(g.nationality, ''), v_source.nationality),
      preferred_language = COALESCE(NULLIF(g.preferred_language, ''), v_source.preferred_language),
      preferred_contact_method = COALESCE(NULLIF(g.preferred_contact_method, ''), v_source.preferred_contact_method),
      employer = COALESCE(NULLIF(g.employer, ''), v_source.employer),
      job_title = COALESCE(NULLIF(g.job_title, ''), v_source.job_title),
      work_email = COALESCE(g.work_email, v_source.work_email),
      work_phone = COALESCE(NULLIF(g.work_phone, ''), v_source.work_phone),
      photo_url = COALESCE(g.photo_url, v_source.photo_url),
      legacy_payload = jsonb_set(
        COALESCE(g.legacy_payload, '{}'::jsonb),
        '{merged_guardian_records}',
        (
          CASE
            WHEN jsonb_typeof(g.legacy_payload -> 'merged_guardian_records') = 'array'
              THEN g.legacy_payload -> 'merged_guardian_records'
            ELSE '[]'::jsonb
          END
        ) || jsonb_build_array(
          jsonb_build_object(
            'record', v_source_snapshot,
            'merged_at', now(),
            'merged_by', auth.uid()
          )
        ),
        true
      ),
      updated_at = now()
    WHERE g.school_id = v_school_id
      AND g.id = p_keep_guardian_id;

    -- Keep the legacy mobile field aligned with the chosen primary phone for
    -- older ATIS pages that still read guardians.mobile.
    SELECT p.phone_number
    INTO v_primary_phone
    FROM public.guardian_phone_numbers p
    WHERE p.school_id = v_school_id
      AND p.guardian_id = p_keep_guardian_id
      AND p.is_primary
    LIMIT 1;

    IF v_primary_phone IS NOT NULL THEN
      UPDATE public.guardians
      SET mobile = '0' || substring(v_primary_phone FROM 4)
      WHERE school_id = v_school_id
        AND id = p_keep_guardian_id
        AND public.normalize_ghana_phone(mobile) IS DISTINCT FROM v_primary_phone;
    END IF;

    INSERT INTO public.audit_logs (
      school_id, actor_user_id, action, entity_type, entity_id, details
    )
    VALUES (
      v_school_id,
      auth.uid(),
      'Guardian Records Merged',
      'guardian',
      p_keep_guardian_id,
      jsonb_build_object(
        'retained_guardian_id', p_keep_guardian_id,
        'merged_guardian_id', v_source.id,
        'source_guardian_snapshot', v_source_snapshot,
        'retained_guardian_before', v_target_snapshot,
        'source_phone_numbers', v_source_phone_snapshot,
        'source_student_guardian_links', v_source_link_snapshot,
        'student_links_processed', v_source_link_count
      )
    );

    DELETE FROM public.guardians
    WHERE school_id = v_school_id
      AND id = v_source.id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A duplicate parent record could not be removed. No changes were committed';
    END IF;

    v_merged_count := v_merged_count + 1;
  END LOOP;

  SELECT count(DISTINCT sg.student_id)
  INTO v_linked_student_count
  FROM public.student_guardians sg
  WHERE sg.school_id = v_school_id
    AND sg.guardian_id = p_keep_guardian_id;

  SELECT count(*)
  INTO v_phone_count
  FROM public.guardian_phone_numbers p
  WHERE p.school_id = v_school_id
    AND p.guardian_id = p_keep_guardian_id;

  RETURN jsonb_build_object(
    'retained_guardian_id', p_keep_guardian_id,
    'merged_guardian_count', v_merged_count,
    'student_links_processed', v_processed_link_count,
    'linked_student_count', v_linked_student_count,
    'phone_number_count', v_phone_count
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merge_guardian_records(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_guardian_records(uuid, uuid[]) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
