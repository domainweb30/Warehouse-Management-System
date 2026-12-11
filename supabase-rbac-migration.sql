-- Apply after supabase-schema.sql. Safe to rerun.

alter table public.wms_user_roles
  drop constraint if exists wms_user_roles_role_check;
alter table public.wms_user_roles
  add constraint wms_user_roles_role_check
  check (role in ('admin', 'manager', 'director', 'receiving'));

create table if not exists public.wms_audit_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id),
  action text not null,
  revision bigint,
  record_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.wms_audit_log enable row level security;
revoke all on public.wms_audit_log from anon, authenticated;
grant select on public.wms_audit_log to authenticated;
drop policy if exists "Warehouse roles can read audit log" on public.wms_audit_log;
create policy "Warehouse roles can read audit log"
  on public.wms_audit_log for select to authenticated
  using (
    public.wms_current_role() in ('admin', 'manager', 'director')
    or (public.wms_current_role() = 'receiving' and user_id = auth.uid())
  );

do $$
declare
  table_name text;
  receiving_can_read boolean;
begin
  foreach table_name in array array[
    'wms_meta', 'wms_settings', 'wms_materials', 'wms_suppliers',
    'wms_locations', 'wms_receipts', 'wms_receipt_items', 'wms_qc',
    'wms_putaways', 'wms_issues', 'wms_stock', 'wms_movements',
    'wms_opnames', 'wms_activities', 'wms_kpi_history',
    'wms_decision_logs', 'wms_corrective_actions'
  ]
  loop
    receiving_can_read := table_name in (
      'wms_materials', 'wms_locations', 'wms_qc', 'wms_stock', 'wms_movements'
    );
    execute format('drop policy if exists "Authenticated warehouse access" on public.%I', table_name);
    execute format('drop policy if exists "Authenticated warehouse read" on public.%I', table_name);
    execute format('drop policy if exists "Role based warehouse read" on public.%I', table_name);
    if receiving_can_read then
      execute format(
        'create policy "Role based warehouse read" on public.%I for select to authenticated using (public.wms_current_role() in (''admin'', ''manager'', ''director'') or public.wms_current_role() = ''receiving'')',
        table_name
      );
    else
      execute format(
        'create policy "Role based warehouse read" on public.%I for select to authenticated using (public.wms_current_role() in (''admin'', ''manager'', ''director''))',
        table_name
      );
    end if;
    execute format('revoke insert, update, delete on public.%I from authenticated', table_name);
  end loop;
end
$$;

create or replace function public.wms_load_db()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  current_revision bigint;
  v_current_role text;
  result_db jsonb;
  rows_json jsonb;
  collection_key text;
  table_name text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  v_current_role := public.wms_current_role();
  if v_current_role is null or v_current_role not in ('admin', 'manager', 'director', 'receiving') then
    raise exception 'Peran akun belum ditetapkan. Hubungi admin WMS.';
  end if;

  select revision into current_revision from public.wms_meta where id = true;
  if current_revision = 0 then
    return jsonb_build_object('revision', current_revision, 'db', null);
  end if;

  result_db := jsonb_build_object('schemaVersion', 2);
  for collection_key, table_name in
    select * from (values
      ('materials', 'wms_materials'),
      ('suppliers', 'wms_suppliers'),
      ('locations', 'wms_locations'),
      ('receipts', 'wms_receipts'),
      ('receiptItems', 'wms_receipt_items'),
      ('qc', 'wms_qc'),
      ('putaways', 'wms_putaways'),
      ('issues', 'wms_issues'),
      ('stock', 'wms_stock'),
      ('movements', 'wms_movements'),
      ('opnames', 'wms_opnames'),
      ('activities', 'wms_activities'),
      ('kpiHistory', 'wms_kpi_history'),
      ('decisionLogs', 'wms_decision_logs'),
      ('correctiveActions', 'wms_corrective_actions')
    ) as collections(key, table_name)
  loop
    execute format(
      'select coalesce(jsonb_agg(record order by id), ''[]''::jsonb) from public.%I',
      table_name
    ) into rows_json;
    result_db := jsonb_set(result_db, array[collection_key], rows_json, true);
  end loop;

  select record into rows_json from public.wms_settings where id = true;
  result_db := result_db || coalesce(rows_json, '{"settings": {}, "performanceSettings": {}}'::jsonb);

  if v_current_role = 'receiving' then
    result_db := jsonb_build_object(
      'schemaVersion', 2,
      'materials', coalesce(result_db -> 'materials', '[]'::jsonb),
      'locations', coalesce(result_db -> 'locations', '[]'::jsonb),
      'qc', coalesce(result_db -> 'qc', '[]'::jsonb),
      'stock', coalesce(result_db -> 'stock', '[]'::jsonb),
      'movements', coalesce(result_db -> 'movements', '[]'::jsonb),
      'settings', coalesce(result_db -> 'settings', '{}'::jsonb),
      'performanceSettings', coalesce(result_db -> 'performanceSettings', '{}'::jsonb)
    );
  end if;
  return jsonb_build_object('revision', current_revision, 'db', result_db);
end
$$;

revoke all on function public.wms_load_db() from public, anon;
grant execute on function public.wms_load_db() to authenticated;

do $$
begin
  if to_regprocedure('public.wms_save_db_snapshot_legacy(jsonb,bigint)') is null then
    execute 'alter function public.wms_save_db(jsonb, bigint) rename to wms_save_db_snapshot_legacy';
  end if;
end
$$;

revoke all on function public.wms_save_db_snapshot_legacy(jsonb, bigint) from public, anon, authenticated;

create or replace function public.wms_save_db(p_db jsonb, p_expected_revision bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_revision bigint;
  result jsonb;
  row_json jsonb;
  item_json jsonb;
  qc_json jsonb;
  receipt_json jsonb;
  qc_id text;
  receipt_item_id text;
  collection_key text;
  table_name text;
  rows_json jsonb;
  recorded_at timestamptz;
  used_qty numeric;
  requested_qty numeric;
  granted_role text;
begin
  granted_role := public.wms_current_role();
  if auth.uid() is null or granted_role is distinct from 'admin' then
    raise exception 'Hanya Admin Gudang yang dapat mengubah data operasional.';
  end if;
  if p_db is null or jsonb_typeof(p_db) <> 'object' then
    raise exception 'Invalid warehouse data';
  end if;
  foreach qc_id in array array['receipts', 'receiptItems', 'qc', 'putaways', 'stock', 'issues', 'opnames', 'movements']
  loop
    if p_db ? qc_id and jsonb_typeof(p_db -> qc_id) not in ('array', 'null') then
      raise exception 'Invalid collection: %', qc_id;
    end if;
  end loop;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(nullif(p_db -> 'receipts', 'null'::jsonb), '[]'::jsonb)) as receipts(value)
    where nullif(btrim(value ->> 'receiptNo'), '') is null
  ) then
    raise exception 'Nomor Goods Receipt wajib diisi.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(nullif(p_db -> 'receipts', 'null'::jsonb), '[]'::jsonb)) as receipts(value)
    group by value ->> 'receiptNo'
    having count(*) > 1
  ) then
    raise exception 'Nomor Goods Receipt tidak boleh duplikat.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(nullif(p_db -> 'issues', 'null'::jsonb), '[]'::jsonb)) as issues(value)
    where nullif(btrim(coalesce(value ->> 'transactionNo', value ->> 'issueNo')), '') is null
      and not exists (select 1 from public.wms_issues where id = value ->> 'id')
  ) then
    raise exception 'Nomor Goods Issue wajib diisi.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(nullif(p_db -> 'issues', 'null'::jsonb), '[]'::jsonb)) as issues(value)
    where nullif(btrim(coalesce(value ->> 'transactionNo', value ->> 'issueNo')), '') is not null
    group by coalesce(value ->> 'transactionNo', value ->> 'issueNo')
    having count(*) > 1
  ) then
    raise exception 'Nomor Goods Issue tidak boleh duplikat.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(nullif(p_db -> 'opnames', 'null'::jsonb), '[]'::jsonb)) as opnames(value)
    where nullif(btrim(value ->> 'transactionNo'), '') is null
      and not exists (select 1 from public.wms_opnames where id = value ->> 'id')
  ) then
    raise exception 'Nomor Stock Opname wajib diisi.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(nullif(p_db -> 'opnames', 'null'::jsonb), '[]'::jsonb)) as opnames(value)
    where nullif(btrim(value ->> 'transactionNo'), '') is not null
    group by value ->> 'transactionNo'
    having count(*) > 1
  ) then
    raise exception 'Nomor Stock Opname tidak boleh duplikat.';
  end if;

  select revision into current_revision
  from public.wms_meta
  where id = true
  for update;
  if current_revision <> p_expected_revision then
    raise exception 'Data gudang berubah di pengguna lain. Muat ulang aplikasi sebelum mencoba lagi.';
  end if;

  recorded_at := clock_timestamp();
  for collection_key, table_name in
    select * from (values
      ('materials', 'wms_materials'),
      ('suppliers', 'wms_suppliers'),
      ('locations', 'wms_locations'),
      ('receipts', 'wms_receipts'),
      ('receiptItems', 'wms_receipt_items'),
      ('putaways', 'wms_putaways'),
      ('issues', 'wms_issues'),
      ('stock', 'wms_stock'),
      ('movements', 'wms_movements'),
      ('opnames', 'wms_opnames'),
      ('activities', 'wms_activities'),
      ('kpiHistory', 'wms_kpi_history'),
      ('decisionLogs', 'wms_decision_logs'),
      ('correctiveActions', 'wms_corrective_actions')
    ) as collections(key, table_name)
  loop
    execute format(
      'select coalesce(jsonb_agg(case when exists (select 1 from public.%I old where old.id = entry.value ->> ''id'') then entry.value || jsonb_build_object(''createdBy'', coalesce(nullif((select old.record -> ''createdBy'' from public.%I old where old.id = entry.value ->> ''id''), ''null''::jsonb), entry.value -> ''createdBy''), ''createdAt'', coalesce(nullif((select old.record -> ''createdAt'' from public.%I old where old.id = entry.value ->> ''id''), ''null''::jsonb), nullif(entry.value -> ''createdAt'', ''null''::jsonb), to_jsonb($3)), ''updatedBy'', $2, ''updatedAt'', $3, ''recordedAt'', $3) else entry.value || jsonb_build_object(''createdBy'', $2, ''updatedBy'', $2, ''createdAt'', coalesce(nullif(entry.value -> ''createdAt'', ''null''::jsonb), to_jsonb($3)), ''updatedAt'', $3, ''recordedAt'', $3) end order by entry.ordinality), ''[]''::jsonb) from jsonb_array_elements(coalesce(nullif($1, ''null''::jsonb), ''[]''::jsonb)) with ordinality as entry(value, ordinality)',
      table_name,
      table_name,
      table_name
    ) into rows_json using p_db -> collection_key, auth.uid()::text, recorded_at;
    p_db := jsonb_set(p_db, array[collection_key], rows_json, true);
  end loop;

  for item_json in
    select value from jsonb_array_elements(coalesce(nullif(p_db -> 'receipts', 'null'::jsonb), '[]'::jsonb))
  loop
    if nullif(item_json ->> 'qcId', '') is null and not exists (
      select 1 from public.wms_receipts where id = item_json ->> 'id'
    ) then
      raise exception 'Goods Receipt baru wajib merujuk hasil QC passed.';
    end if;
    if nullif(item_json ->> 'qcId', '') is not null and not exists (
      select 1
      from jsonb_array_elements(coalesce(nullif(p_db -> 'qc', 'null'::jsonb), '[]'::jsonb)) q
      where q ->> 'id' = item_json ->> 'qcId'
    ) then
      raise exception 'Hasil QC untuk Goods Receipt tidak ditemukan.';
    end if;
  end loop;

  for qc_json in
    select value from jsonb_array_elements(coalesce(nullif(p_db -> 'qc', 'null'::jsonb), '[]'::jsonb))
  loop
    qc_id := qc_json ->> 'id';
    if nullif(qc_json ->> 'passedQty', '') is null then
      continue;
    end if;
    requested_qty := (qc_json ->> 'passedQty')::numeric;
    select coalesce(sum((value ->> 'qty')::numeric), 0)
      into used_qty
      from jsonb_array_elements(coalesce(nullif(p_db -> 'receiptItems', 'null'::jsonb), '[]'::jsonb))
      where value ->> 'qcId' = qc_id;
    if used_qty > requested_qty then
      raise exception 'Qty passed QC tidak boleh lebih kecil dari Goods Receipt yang sudah dibuat.';
    end if;
  end loop;

  for item_json in
    select value from jsonb_array_elements(coalesce(nullif(p_db -> 'receiptItems', 'null'::jsonb), '[]'::jsonb))
  loop
    qc_id := nullif(item_json ->> 'qcId', '');
    if qc_id is null then
      continue;
    end if;
    if nullif(item_json ->> 'qty', '') is null or (item_json ->> 'qty')::numeric <= 0 then
      raise exception 'Qty Goods Receipt harus lebih dari nol.';
    end if;
    select value into qc_json
      from jsonb_array_elements(coalesce(nullif(p_db -> 'qc', 'null'::jsonb), '[]'::jsonb))
      where value ->> 'id' = qc_id;
    if qc_json is null or coalesce((qc_json ->> 'passedQty')::numeric, 0) <= 0 then
      raise exception 'Goods Receipt hanya dapat dibuat dari qty QC passed.';
    end if;
    select coalesce(sum((value ->> 'qty')::numeric), 0)
      into used_qty
      from jsonb_array_elements(coalesce(nullif(p_db -> 'receiptItems', 'null'::jsonb), '[]'::jsonb))
      where value ->> 'qcId' = qc_id;
    if used_qty > (qc_json ->> 'passedQty')::numeric then
      raise exception 'Total Goods Receipt melebihi qty passed QC.';
    end if;
    if not exists (
      select 1
      from jsonb_array_elements(coalesce(nullif(p_db -> 'receipts', 'null'::jsonb), '[]'::jsonb)) receipt
      where receipt ->> 'id' = item_json ->> 'receiptId'
        and receipt ->> 'qcId' = qc_id
        and receipt ->> 'materialId' = item_json ->> 'materialId'
    ) then
      raise exception 'Item Goods Receipt tidak cocok dengan transaksi penerimaan.';
    end if;
  end loop;

  for receipt_json in
    select value from jsonb_array_elements(coalesce(nullif(p_db -> 'receipts', 'null'::jsonb), '[]'::jsonb))
  loop
    if nullif(receipt_json ->> 'qcId', '') is null then
      continue;
    end if;
    select coalesce(sum((value ->> 'qty')::numeric), 0)
      into used_qty
      from jsonb_array_elements(coalesce(nullif(p_db -> 'receiptItems', 'null'::jsonb), '[]'::jsonb))
      where value ->> 'receiptId' = receipt_json ->> 'id'
        and value ->> 'qcId' = receipt_json ->> 'qcId';
    if nullif(receipt_json ->> 'qty', '') is null
      or abs(used_qty - (receipt_json ->> 'qty')::numeric) > 0.000001 then
      raise exception 'Qty transaksi Goods Receipt harus sama dengan total item penerimaan.';
    end if;
  end loop;

  for item_json in
    select value from jsonb_array_elements(coalesce(nullif(p_db -> 'putaways', 'null'::jsonb), '[]'::jsonb))
  loop
    receipt_item_id := nullif(item_json ->> 'receiptItemId', '');
    if receipt_item_id is null then
      if not exists (select 1 from public.wms_putaways where id = item_json ->> 'id') then
        raise exception 'Putaway baru wajib merujuk item Goods Receipt yang lolos QC.';
      end if;
      continue;
    end if;
    select value into row_json
      from jsonb_array_elements(coalesce(nullif(p_db -> 'receiptItems', 'null'::jsonb), '[]'::jsonb))
      where value ->> 'id' = receipt_item_id;
    if row_json is null or nullif(row_json ->> 'qcId', '') is null then
      raise exception 'Putaway hanya dapat memproses item Goods Receipt yang terkait QC.';
    end if;
    if nullif(item_json ->> 'qty', '') is null or (item_json ->> 'qty')::numeric <= 0
      or nullif(item_json ->> 'locationId', '') is null
      or item_json ->> 'materialId' is distinct from row_json ->> 'materialId'
      or item_json ->> 'qcId' is distinct from row_json ->> 'qcId'
      or item_json ->> 'receiptId' is distinct from row_json ->> 'receiptId' then
      raise exception 'Qty atau material Putaway tidak valid.';
    end if;
    select coalesce(sum((value ->> 'qty')::numeric), 0)
      into used_qty
      from jsonb_array_elements(coalesce(nullif(p_db -> 'putaways', 'null'::jsonb), '[]'::jsonb))
      where value ->> 'receiptItemId' = receipt_item_id;
    if used_qty > (row_json ->> 'qty')::numeric then
      raise exception 'Total Putaway melebihi qty Goods Receipt.';
    end if;
  end loop;

  result := public.wms_save_db_snapshot_legacy(p_db, p_expected_revision);
  insert into public.wms_audit_log (user_id, action, revision, details)
  values (
    auth.uid(),
    'warehouse_snapshot_saved',
    (result ->> 'revision')::bigint,
    jsonb_build_object(
      'receiptCount', jsonb_array_length(coalesce(nullif(p_db -> 'receipts', 'null'::jsonb), '[]'::jsonb)),
      'putawayCount', jsonb_array_length(coalesce(nullif(p_db -> 'putaways', 'null'::jsonb), '[]'::jsonb)),
      'issueCount', jsonb_array_length(coalesce(nullif(p_db -> 'issues', 'null'::jsonb), '[]'::jsonb))
    )
  );
  return result;
end
$$;

revoke all on function public.wms_save_db(jsonb, bigint) from public, anon;
grant execute on function public.wms_save_db(jsonb, bigint) to authenticated;

create or replace function public.wms_save_qc(p_record jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  granted_role text;
  qc_id text;
  previous_record jsonb;
  saved_record jsonb;
  qc_status text;
  received_qty numeric;
  passed_qty numeric;
  hold_qty numeric;
  rejected_qty numeric;
  gr_qty numeric;
  current_revision bigint;
  next_revision bigint;
  was_created boolean;
begin
  granted_role := public.wms_current_role();
  if auth.uid() is null or granted_role is distinct from 'receiving' then
    raise exception 'Hanya Receiving yang dapat menyimpan hasil QC.';
  end if;
  if p_record is null or jsonb_typeof(p_record) <> 'object' then
    raise exception 'Data QC tidak valid.';
  end if;
  qc_id := nullif(btrim(p_record ->> 'id'), '');
  if qc_id is null or nullif(btrim(p_record ->> 'materialId'), '') is null
    or nullif(btrim(p_record ->> 'inspector'), '') is null then
    raise exception 'ID, material, dan inspector QC wajib diisi.';
  end if;
  begin
    received_qty := (p_record ->> 'receivedQty')::numeric;
    passed_qty := (p_record ->> 'passedQty')::numeric;
    hold_qty := (p_record ->> 'holdQty')::numeric;
    rejected_qty := (p_record ->> 'rejectedQty')::numeric;
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception 'Kuantitas QC harus berupa angka yang valid.';
  end;
  if received_qty is null or passed_qty is null or hold_qty is null or rejected_qty is null
    or received_qty <= 0 or passed_qty < 0 or hold_qty < 0 or rejected_qty < 0
    or abs(received_qty - passed_qty - hold_qty - rejected_qty) > 0.000001 then
    raise exception 'Jumlah passed, hold, dan rejected harus sama dengan qty diterima.';
  end if;
  if not exists (select 1 from public.wms_materials where id = p_record ->> 'materialId') then
    raise exception 'Material QC tidak ditemukan.';
  end if;

  select revision into current_revision
  from public.wms_meta
  where id = true
  for update;
  select record into previous_record from public.wms_qc where id = qc_id for update;
  was_created := previous_record is null;
  if granted_role = 'receiving' and not was_created
    and previous_record ->> 'createdBy' is distinct from auth.uid()::text then
    raise exception 'Receiving hanya dapat memperbarui catatan QC yang dibuatnya sendiri.';
  end if;
  select coalesce(sum((record ->> 'qty')::numeric), 0)
    into gr_qty
    from public.wms_receipt_items
    where record ->> 'qcId' = qc_id;
  if passed_qty < gr_qty then
    raise exception 'Qty passed tidak boleh lebih kecil dari Goods Receipt yang sudah diproses.';
  end if;
  if gr_qty > 0 and previous_record ->> 'materialId' is distinct from p_record ->> 'materialId' then
    raise exception 'Material QC tidak dapat diubah setelah Goods Receipt dibuat.';
  end if;

  if hold_qty > 0 then
    qc_status := 'HOLD';
  elsif passed_qty > 0 and rejected_qty > 0 then
    qc_status := 'PARTIAL';
  elsif passed_qty > 0 then
    qc_status := 'PASSED';
  else
    qc_status := 'REJECTED';
  end if;
  saved_record := p_record || jsonb_build_object(
    'id', qc_id,
    'status', qc_status,
    'createdBy', coalesce(previous_record ->> 'createdBy', auth.uid()::text),
    'updatedBy', auth.uid()::text,
    'createdAt', coalesce(previous_record ->> 'createdAt', clock_timestamp()::text),
    'updatedAt', clock_timestamp()::text
  );
  insert into public.wms_qc (id, record)
  values (qc_id, saved_record)
  on conflict (id) do update set record = excluded.record;

  next_revision := current_revision + 1;
  update public.wms_meta set revision = next_revision where id = true;
  insert into public.wms_audit_log (user_id, action, revision, record_id, details)
  values (
    auth.uid(),
    case when was_created then 'qc_created' else 'qc_updated' end,
    next_revision,
    qc_id,
    jsonb_build_object('status', qc_status, 'materialId', p_record ->> 'materialId')
  );
  return jsonb_build_object('revision', next_revision, 'record', saved_record);
end
$$;

revoke all on function public.wms_save_qc(jsonb) from public, anon;
grant execute on function public.wms_save_qc(jsonb) to authenticated;
