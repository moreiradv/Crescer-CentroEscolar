import pg from 'pg';
import { filterEnrollmentRecords, mergeEnrollmentRecords } from './enrollment-recovery.js';
import { canAccessAgenda, findAssignment, visibleClassIds } from './teacher-access.js';

const { Pool } = pg;
const OLD_API = 'https://crescer-gestao-escolar.davi-gonzaga1.chatgpt.site';
const PUBLIC_ORIGIN = 'https://crescer-escola-web.vercel.app';
const OFFICIAL_SCHOOL_YEARS = [2026, 2027, 2028, 2029];
const OFFICIAL_GRADES = ['Infantil 3', 'Infantil 4', 'Infantil 5', '1º Ano', '2º Ano', '3º Ano', '4º Ano', '5º Ano', '6º Ano', '7º Ano'];
const MANAGER_ROLES = new Set(['Administrador', 'Coordenação', 'Gestão Escolar', 'Financeiro']);
const ENROLLMENT_ROLES = new Set(['Administrador', 'Coordenação', 'Gestão Escolar', 'Financeiro']);
const PEDAGOGICAL_ROLES = new Set(['Administrador', 'Coordenação', 'Gestão Escolar', 'Professor']);
const MANAGER_ONLY_ROUTES = [
  /^\/api\/indicators(?:\?|$)/,
  /^\/api\/users(?:\/|$)/,
  /^\/api\/teacher-assignments(?:\/|$)/,
  /^\/api\/audit(?:\?|$)/,
  /^\/api\/progressions(?:\/|$)/,
  /^\/api\/progression-rules(?:\/|$)/,
  /^\/api\/students\/\d+\/promote$/,
];

let legacyPool;
let neonPool;
let schemaPromise;
let schemaDatabase;
let studentIntegrityPromise;
let studentIntegrityDatabase;
let migrationPromise;
let activeDatabaseProvider = 'unconfigured';
let migrationStage = 'idle';
let lastMigrationError = null;

function legacyDatabase() {
  const connectionString = process.env.DATABASE_URL_POOLED || process.env.DATABASE_URL;
  if (!connectionString) return null;
  if (!legacyPool) legacyPool = new Pool({ connectionString, max: 3, idleTimeoutMillis: 20000 });
  return legacyPool;
}

function neonDatabase() {
  const connectionString = process.env.NEON_DATABASE_URL;
  if (!connectionString) return null;
  if (!neonPool) neonPool = new Pool({ connectionString, max: 3, idleTimeoutMillis: 20000 });
  return neonPool;
}

async function ensureSchemaObjects(db) {
  return db.query(`
    CREATE TABLE IF NOT EXISTS crescer_library_books (
      id BIGSERIAL PRIMARY KEY,
      accession_code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      title_key TEXT NOT NULL,
      author TEXT,
      author_key TEXT NOT NULL DEFAULT '',
      synopsis TEXT,
      publisher TEXT,
      age_range TEXT,
      quantity INTEGER,
      created_by BIGINT,
      created_by_name TEXT,
      updated_by BIGINT,
      updated_by_name TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      UNIQUE (title_key, author_key)
    );
    CREATE TABLE IF NOT EXISTS crescer_agendas (
      id BIGSERIAL PRIMARY KEY,
      agenda_date TEXT NOT NULL,
      class_id BIGINT NOT NULL,
      subject_id BIGINT,
      subject_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      subject_component TEXT,
      teacher_name TEXT,
      content TEXT NOT NULL,
      materials JSONB NOT NULL DEFAULT '[]'::jsonb,
      notes TEXT,
      no_agenda BOOLEAN NOT NULL DEFAULT FALSE,
      agenda_status TEXT NOT NULL DEFAULT 'Concluída',
      created_by BIGINT NOT NULL,
      created_by_name TEXT NOT NULL,
      updated_by BIGINT,
      updated_by_name TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crescer_agendas_date_class_idx ON crescer_agendas (agenda_date, class_id);
    ALTER TABLE crescer_agendas ADD COLUMN IF NOT EXISTS subject_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE crescer_agendas ADD COLUMN IF NOT EXISTS agenda_status TEXT NOT NULL DEFAULT 'Concluída';
    ALTER TABLE crescer_agendas ADD COLUMN IF NOT EXISTS updated_by BIGINT;
    ALTER TABLE crescer_agendas ADD COLUMN IF NOT EXISTS updated_by_name TEXT;
    CREATE TABLE IF NOT EXISTS crescer_agenda_history (
      id BIGSERIAL PRIMARY KEY,
      agenda_source TEXT NOT NULL,
      agenda_id BIGINT NOT NULL,
      action TEXT NOT NULL,
      actor_id BIGINT NOT NULL,
      actor_name TEXT NOT NULL,
      before_data JSONB,
      after_data JSONB,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crescer_agenda_history_agenda_idx ON crescer_agenda_history (agenda_source, agenda_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS crescer_agenda_tombstones (
      upstream_agenda_id BIGINT PRIMARY KEY,
      deleted_by BIGINT NOT NULL,
      deleted_by_name TEXT NOT NULL,
      deleted_at BIGINT NOT NULL,
      snapshot JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crescer_agenda_upstream_overrides (
      upstream_agenda_id BIGINT PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_by BIGINT NOT NULL,
      updated_by_name TEXT NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crescer_teacher_assignment_details (
      upstream_assignment_id BIGINT PRIMARY KEY,
      user_id BIGINT NOT NULL,
      education_stage TEXT NOT NULL,
      class_id BIGINT NOT NULL,
      subject_id BIGINT,
      school_year INTEGER NOT NULL,
      grade_level TEXT NOT NULL,
      class_name TEXT NOT NULL,
      subject_name TEXT,
      can_attendance BOOLEAN NOT NULL DEFAULT TRUE,
      can_agenda BOOLEAN NOT NULL DEFAULT TRUE,
      status TEXT NOT NULL DEFAULT 'active',
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crescer_teacher_assignment_user_idx ON crescer_teacher_assignment_details (user_id, status, school_year);
    CREATE TABLE IF NOT EXISTS crescer_teacher_access_assignments (
      id BIGSERIAL PRIMARY KEY,
      legacy_assignment_id BIGINT UNIQUE,
      teacher_user_id BIGINT NOT NULL,
      class_id BIGINT NOT NULL,
      subject_id BIGINT NOT NULL,
      school_year INTEGER NOT NULL,
      education_stage TEXT NOT NULL,
      can_attendance BOOLEAN NOT NULL DEFAULT TRUE,
      can_agenda BOOLEAN NOT NULL DEFAULT TRUE,
      status TEXT NOT NULL DEFAULT 'active',
      created_by BIGINT,
      updated_by BIGINT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      UNIQUE (teacher_user_id,class_id,subject_id,school_year)
    );
    CREATE INDEX IF NOT EXISTS crescer_teacher_access_user_idx ON crescer_teacher_access_assignments (teacher_user_id,status,school_year);
    CREATE TABLE IF NOT EXISTS crescer_academic_classes (
      id BIGINT PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crescer_academic_subjects (
      id BIGINT PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crescer_attendance_records (
      id BIGSERIAL PRIMARY KEY,
      attendance_date TEXT NOT NULL,
      class_id BIGINT NOT NULL,
      student_id BIGINT NOT NULL,
      subject_id BIGINT,
      school_year INTEGER NOT NULL,
      assignment_id BIGINT REFERENCES crescer_teacher_access_assignments(id),
      teacher_user_id BIGINT NOT NULL,
      teacher_name TEXT NOT NULL,
      status TEXT NOT NULL,
      notes TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      UNIQUE (attendance_date,student_id,assignment_id)
    );
    CREATE INDEX IF NOT EXISTS crescer_attendance_scope_idx ON crescer_attendance_records (attendance_date,class_id,assignment_id);
    CREATE TABLE IF NOT EXISTS crescer_students (
      id BIGINT PRIMARY KEY,
      registration TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      birth_date TEXT,
      guardian_name TEXT,
      guardian_phone TEXT,
      mother_name TEXT,
      father_name TEXT,
      guardian_email TEXT,
      address TEXT,
      enrollment_notes TEXT,
      current_class_id BIGINT,
      status TEXT NOT NULL DEFAULT 'active',
      created_by BIGINT,
      updated_by BIGINT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crescer_student_memberships (
      id BIGINT PRIMARY KEY,
      student_id BIGINT NOT NULL REFERENCES crescer_students(id) ON DELETE CASCADE,
      class_id BIGINT NOT NULL,
      school_year INTEGER NOT NULL,
      is_current BOOLEAN NOT NULL DEFAULT FALSE,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      UNIQUE(student_id, school_year)
    );
    CREATE INDEX IF NOT EXISTS crescer_student_memberships_year_idx ON crescer_student_memberships (school_year,class_id);
    CREATE TABLE IF NOT EXISTS crescer_student_change_history (
      id BIGSERIAL PRIMARY KEY,
      student_id BIGINT NOT NULL REFERENCES crescer_students(id) ON DELETE CASCADE,
      membership_id BIGINT,
      action TEXT NOT NULL,
      actor_user_id BIGINT,
      actor_name TEXT,
      before_data JSONB,
      after_data JSONB,
      created_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crescer_student_annual_enrollments (
      id BIGINT PRIMARY KEY,
      student_id BIGINT NOT NULL REFERENCES crescer_students(id) ON DELETE CASCADE,
      membership_id BIGINT NOT NULL REFERENCES crescer_student_memberships(id) ON DELETE CASCADE,
      class_id BIGINT NOT NULL,
      school_year INTEGER NOT NULL,
      enrollment_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      UNIQUE(student_id, school_year)
    );
    CREATE TABLE IF NOT EXISTS crescer_progression_batches (
      id BIGSERIAL PRIMARY KEY,
      source_class_id BIGINT NOT NULL,
      target_class_id BIGINT NOT NULL,
      source_school_year INTEGER NOT NULL,
      target_school_year INTEGER NOT NULL,
      source_grade TEXT NOT NULL,
      target_grade TEXT NOT NULL,
      total_students INTEGER NOT NULL,
      progressed_students INTEGER NOT NULL,
      already_linked_students INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      actor_user_id BIGINT NOT NULL,
      actor_name TEXT NOT NULL,
      created_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crescer_progression_batch_items (
      batch_id BIGINT NOT NULL REFERENCES crescer_progression_batches(id) ON DELETE CASCADE,
      student_id BIGINT NOT NULL REFERENCES crescer_students(id) ON DELETE RESTRICT,
      source_membership_id BIGINT NOT NULL REFERENCES crescer_student_memberships(id) ON DELETE RESTRICT,
      target_membership_id BIGINT NOT NULL REFERENCES crescer_student_memberships(id) ON DELETE RESTRICT,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (batch_id, student_id)
    );
    CREATE INDEX IF NOT EXISTS crescer_progression_batch_route_idx ON crescer_progression_batches (source_class_id,target_class_id,source_school_year,target_school_year);
    CREATE TABLE IF NOT EXISTS crescer_enrollment_snapshots (
      upstream_id BIGINT PRIMARY KEY,
      student_key TEXT NOT NULL,
      school_year INTEGER,
      payload JSONB NOT NULL,
      detail_payload JSONB,
      synced_at BIGINT NOT NULL
    );
    ALTER TABLE crescer_enrollment_snapshots ADD COLUMN IF NOT EXISTS detail_payload JSONB;
    CREATE INDEX IF NOT EXISTS crescer_enrollment_snapshots_student_idx ON crescer_enrollment_snapshots (student_key,school_year);
    CREATE TABLE IF NOT EXISTS crescer_recovery_backups (
      id BIGSERIAL PRIMARY KEY,
      reason TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      students_count INTEGER NOT NULL,
      memberships_count INTEGER NOT NULL,
      annual_enrollments_count INTEGER NOT NULL,
      classes_count INTEGER NOT NULL,
      agendas_count INTEGER NOT NULL,
      attendance_count INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crescer_recovery_backup_rows (
      backup_id BIGINT NOT NULL REFERENCES crescer_recovery_backups(id) ON DELETE RESTRICT,
      source_table TEXT NOT NULL,
      row_key TEXT NOT NULL,
      payload JSONB NOT NULL,
      PRIMARY KEY (backup_id,source_table,row_key)
    );
    CREATE TABLE IF NOT EXISTS crescer_database_migrations (
      migration_key TEXT PRIMARY KEY,
      source_name TEXT NOT NULL,
      target_name TEXT NOT NULL,
      summary JSONB NOT NULL,
      created_at BIGINT NOT NULL
    );
  `);
}

const MIGRATION_TABLES = [
  'crescer_library_books',
  'crescer_agendas',
  'crescer_agenda_history',
  'crescer_agenda_tombstones',
  'crescer_agenda_upstream_overrides',
  'crescer_teacher_assignment_details',
  'crescer_academic_classes',
  'crescer_academic_subjects',
  'crescer_teacher_access_assignments',
  'crescer_attendance_records',
  'crescer_students',
  'crescer_student_memberships',
  'crescer_student_change_history',
  'crescer_student_annual_enrollments',
  'crescer_progression_batches',
  'crescer_progression_batch_items',
  'crescer_enrollment_snapshots',
  'crescer_recovery_backups',
  'crescer_recovery_backup_rows',
];

function sqlIdentifier(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

async function tableSignature(client, table) {
  const quotedTable = sqlIdentifier(table);
  const result = await client.query(`SELECT count(*)::int AS row_count,
    md5(COALESCE(string_agg(row_hash,'' ORDER BY row_hash),'')) AS checksum
    FROM (SELECT md5(to_jsonb(source_row)::text) AS row_hash FROM ${quotedTable} source_row) rows`);
  return { count: Number(result.rows[0]?.row_count || 0), checksum: String(result.rows[0]?.checksum || '') };
}

async function databaseSignatures(client) {
  const signatures = {};
  for (const table of MIGRATION_TABLES) signatures[table] = await tableSignature(client, table);
  return signatures;
}

function equalSignatures(source, target) {
  return MIGRATION_TABLES.every(table => source[table]?.count === target[table]?.count && source[table]?.checksum === target[table]?.checksum);
}

async function copyTable(sourceClient, targetClient, table) {
  const columnsResult = await sourceClient.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [table]);
  const columns = columnsResult.rows.map(row => row.column_name);
  if (!columns.length) throw new Error(`Tabela de origem ausente: ${table}.`);
  const targetColumnsResult = await targetClient.query(`SELECT column_name,udt_name FROM information_schema.columns
    WHERE table_schema='public' AND table_name=$1`, [table]);
  const targetTypes = new Map(targetColumnsResult.rows.map(row => [row.column_name, row.udt_name]));
  const quotedTable = sqlIdentifier(table);
  const quotedColumns = columns.map(sqlIdentifier).join(',');
  const sourceRows = await sourceClient.query(`SELECT ${quotedColumns} FROM ${quotedTable}`);
  const chunkSize = Math.max(1, Math.min(200, Math.floor(60000 / columns.length)));
  for (let offset = 0; offset < sourceRows.rows.length; offset += chunkSize) {
    const chunk = sourceRows.rows.slice(offset, offset + chunkSize);
    const values = [];
    const tuples = chunk.map(row => `(${columns.map(column => {
      const value = row[column];
      const targetType = targetTypes.get(column);
      values.push(value !== null && value !== undefined && ['json', 'jsonb'].includes(targetType) ? JSON.stringify(value) : value);
      return `$${values.length}`;
    }).join(',')})`);
    await targetClient.query(`INSERT INTO ${quotedTable} (${quotedColumns}) VALUES ${tuples.join(',')}`, values);
  }
}

async function synchronizeSequences(targetClient) {
  for (const table of MIGRATION_TABLES) {
    const idColumn = await targetClient.query(`SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name=$1 AND column_name='id'`, [table]);
    if (!idColumn.rowCount) continue;
    const sequence = await targetClient.query("SELECT pg_get_serial_sequence($1,'id') AS sequence_name", [table]);
    const sequenceName = sequence.rows[0]?.sequence_name;
    if (!sequenceName) continue;
    const maximum = await targetClient.query(`SELECT max(id)::bigint AS maximum FROM ${sqlIdentifier(table)}`);
    const value = maximum.rows[0]?.maximum;
    await targetClient.query('SELECT setval($1::regclass,$2::bigint,$3::boolean)', [sequenceName, value || 1, Boolean(value)]);
  }
}

async function migrateLegacyDatabaseToNeon(legacy, target) {
  migrationStage = 'preparing-source-schema';
  await ensureSchemaObjects(legacy);
  migrationStage = 'preparing-target-schema';
  await ensureSchemaObjects(target);
  const sourceClient = await legacy.connect();
  const targetClient = await target.connect();
  try {
    migrationStage = 'opening-snapshot';
    await sourceClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await targetClient.query('BEGIN');
    await targetClient.query('SELECT pg_advisory_xact_lock($1)', [2026120201]);
    const completed = await targetClient.query("SELECT summary FROM crescer_database_migrations WHERE migration_key='initial-neon-import-v1'");
    if (completed.rowCount) {
      await targetClient.query('COMMIT');
      await sourceClient.query('COMMIT');
      migrationStage = 'complete';
      lastMigrationError = null;
      return completed.rows[0].summary;
    }

    migrationStage = 'reading-source-signatures';
    const sourceSignatures = await databaseSignatures(sourceClient);
    migrationStage = 'reading-target-signatures';
    const targetSignatures = await databaseSignatures(targetClient);
    const targetRows = Object.values(targetSignatures).reduce((total, item) => total + item.count, 0);
    if (targetRows > 0) {
      if (!equalSignatures(sourceSignatures, targetSignatures)) {
        throw new Error('O banco Neon contém dados diferentes; a migração automática foi interrompida para evitar sobrescrita.');
      }
    } else {
      for (const table of MIGRATION_TABLES) {
        migrationStage = `copying-${table}`;
        await copyTable(sourceClient, targetClient, table);
      }
      migrationStage = 'synchronizing-sequences';
      await synchronizeSequences(targetClient);
    }

    migrationStage = 'verifying-copy';
    const verifiedSignatures = await databaseSignatures(targetClient);
    if (!equalSignatures(sourceSignatures, verifiedSignatures)) {
      throw new Error('A validação da cópia para o Neon encontrou divergência de registros.');
    }
    const summary = {
      tables: MIGRATION_TABLES.length,
      rows: Object.values(verifiedSignatures).reduce((total, item) => total + item.count, 0),
      verified: true,
    };
    await targetClient.query(`INSERT INTO crescer_database_migrations
      (migration_key,source_name,target_name,summary,created_at) VALUES ($1,$2,$3,$4::jsonb,$5)`,
      ['initial-neon-import-v1', 'prisma-postgres', 'neon-postgres', JSON.stringify(summary), Date.now()]);
    await targetClient.query('COMMIT');
    await sourceClient.query('COMMIT');
    migrationStage = 'complete';
    lastMigrationError = null;
    return summary;
  } catch (error) {
    await Promise.allSettled([targetClient.query('ROLLBACK'), sourceClient.query('ROLLBACK')]);
    throw error;
  } finally {
    targetClient.release();
    sourceClient.release();
  }
}

async function completedNeonMigration(target) {
  try {
    const completed = await target.query("SELECT summary FROM crescer_database_migrations WHERE migration_key='initial-neon-import-v1'");
    return completed.rowCount ? completed.rows[0].summary : null;
  } catch (error) {
    if (error?.code === '42P01') return null;
    throw error;
  }
}

async function activeDatabase() {
  const legacy = legacyDatabase();
  const target = neonDatabase();
  if (target) {
    try {
      const completed = await completedNeonMigration(target);
      if (completed) {
        migrationStage = 'complete';
        lastMigrationError = null;
        activeDatabaseProvider = 'neon';
        return target;
      }
    } catch (error) {
      lastMigrationError = {
        stage: 'checking-neon',
        code: String(error?.code || 'NEON_UNAVAILABLE').slice(0, 40),
        type: String(error?.constructor?.name || 'Error').slice(0, 40),
      };
      if (!legacy) throw error;
      console.error('Neon temporariamente indisponível; tentando o banco anterior.', error);
      activeDatabaseProvider = 'legacy-fallback';
      return legacy;
    }
  }
  if (target && legacy) {
    if (!migrationPromise) {
      migrationPromise = migrateLegacyDatabaseToNeon(legacy, target).catch(error => {
        migrationPromise = null;
        throw error;
      });
    }
    try {
      await migrationPromise;
      activeDatabaseProvider = 'neon';
      return target;
    } catch (error) {
      lastMigrationError = {
        stage: migrationStage,
        code: String(error?.code || 'MIGRATION_ERROR').slice(0, 40),
        type: String(error?.constructor?.name || 'Error').slice(0, 40),
      };
      console.error('Falha segura na migração para o Neon; mantendo banco anterior.', error);
      activeDatabaseProvider = 'legacy-fallback';
      return legacy;
    }
  }
  if (target) {
    activeDatabaseProvider = 'neon';
    return target;
  }
  activeDatabaseProvider = legacy ? 'legacy' : 'unconfigured';
  return legacy;
}

export function databaseProvider() {
  return activeDatabaseProvider;
}

export function databaseMigrationStatus() {
  return activeDatabaseProvider === 'legacy-fallback' ? lastMigrationError : { stage: migrationStage };
}

export async function ensureSchema() {
  const db = await activeDatabase();
  if (!db) throw Object.assign(new Error('Banco persistente da Vercel ainda não está conectado.'), { status: 503 });
  if (schemaDatabase !== db) {
    schemaDatabase = db;
    schemaPromise = null;
    studentIntegrityPromise = null;
    studentIntegrityDatabase = null;
  }
  if (!schemaPromise) schemaPromise = ensureSchemaObjects(db).catch(error => { schemaPromise = null; throw error; });
  await schemaPromise;
  if (studentIntegrityDatabase !== db) {
    studentIntegrityDatabase = db;
    studentIntegrityPromise = null;
  }
  if (!studentIntegrityPromise) {
    studentIntegrityPromise = recoverMissingStudentLinks(db).finally(() => { studentIntegrityPromise = null; });
  }
  await studentIntegrityPromise;
  return db;
}

async function recoverMissingStudentLinks(db) {
  const client = await db.connect();
  const now = Date.now();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [2026120101]);
    const missing = await client.query(`
      SELECT s.id AS student_id,s.current_class_id AS class_id,(c.payload->>'school_year')::integer AS school_year
      FROM crescer_students s
      JOIN crescer_academic_classes c ON c.id=s.current_class_id
      LEFT JOIN crescer_student_memberships m
        ON m.student_id=s.id AND m.school_year=(c.payload->>'school_year')::integer
      WHERE s.status='active'
        AND s.current_class_id IS NOT NULL
        AND c.payload->>'school_year' ~ '^\\d{4}$'
        AND (c.payload->>'school_year')::integer = ANY($1::int[])
        AND m.id IS NULL
      ORDER BY s.id
      FOR UPDATE OF s
    `, [OFFICIAL_SCHOOL_YEARS]);
    if (!missing.rowCount) {
      await client.query('COMMIT');
      return { recovered: 0, backupId: null };
    }

    const counts = await client.query(`SELECT
      (SELECT count(*)::int FROM crescer_students) AS students_count,
      (SELECT count(*)::int FROM crescer_student_memberships) AS memberships_count,
      (SELECT count(*)::int FROM crescer_student_annual_enrollments) AS annual_enrollments_count,
      (SELECT count(*)::int FROM crescer_academic_classes) AS classes_count,
      (SELECT count(*)::int FROM crescer_agendas) AS agendas_count,
      (SELECT count(*)::int FROM crescer_attendance_records) AS attendance_count`);
    const snapshot = counts.rows[0];
    const backup = await client.query(`INSERT INTO crescer_recovery_backups
      (reason,created_at,students_count,memberships_count,annual_enrollments_count,classes_count,agendas_count,attendance_count)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [
      'Recuperacao automatica e segura de vinculos anuais ausentes', now,
      snapshot.students_count, snapshot.memberships_count, snapshot.annual_enrollments_count,
      snapshot.classes_count, snapshot.agendas_count, snapshot.attendance_count,
    ]);
    const backupId = Number(backup.rows[0].id);
    const backupSources = [
      ['crescer_students', 'crescer_students'],
      ['crescer_academic_classes', 'crescer_academic_classes'],
      ['crescer_student_memberships', 'crescer_student_memberships'],
      ['crescer_student_annual_enrollments', 'crescer_student_annual_enrollments'],
      ['crescer_student_change_history', 'crescer_student_change_history'],
      ['crescer_attendance_records', 'crescer_attendance_records'],
      ['crescer_agendas', 'crescer_agendas'],
    ];
    for (const [source, table] of backupSources) {
      await client.query(`INSERT INTO crescer_recovery_backup_rows (backup_id,source_table,row_key,payload)
        SELECT $1,$2,id::text,to_jsonb(source_row) FROM ${table} source_row`, [backupId, source]);
    }

    await client.query('UPDATE crescer_student_memberships SET is_current=FALSE,updated_at=$1 WHERE student_id=ANY($2::bigint[])', [now, missing.rows.map(row => row.student_id)]);
    const inserted = await client.query(`WITH candidates AS (
        SELECT item.student_id,item.class_id,item.school_year,row_number() OVER (ORDER BY item.student_id) AS position
        FROM jsonb_to_recordset($1::jsonb) AS item(student_id bigint,class_id bigint,school_year integer)
      ), base AS (
        SELECT greatest(COALESCE(max(id),0)+1,1000000000) AS first_id FROM crescer_student_memberships
      )
      INSERT INTO crescer_student_memberships (id,student_id,class_id,school_year,is_current,created_at,updated_at)
      SELECT base.first_id+candidates.position-1,candidates.student_id,candidates.class_id,candidates.school_year,TRUE,$2,$2
      FROM candidates CROSS JOIN base
      ON CONFLICT (student_id,school_year) DO NOTHING
      RETURNING id,student_id,class_id,school_year`, [JSON.stringify(missing.rows), now]);

    const newMemberships = inserted.rows;
    if (newMemberships.length !== missing.rowCount) throw new Error(`Recuperacao incompleta: esperados ${missing.rowCount}, inseridos ${newMemberships.length}.`);
    await client.query(`WITH candidates AS (
        SELECT item.student_id,item.id AS membership_id,item.class_id,item.school_year,row_number() OVER (ORDER BY item.student_id) AS position
        FROM jsonb_to_recordset($1::jsonb) AS item(id bigint,student_id bigint,class_id bigint,school_year integer)
      ), base AS (
        SELECT greatest(COALESCE(max(id),0)+1,1000000000) AS first_id FROM crescer_student_annual_enrollments
      )
      INSERT INTO crescer_student_annual_enrollments
        (id,student_id,membership_id,class_id,school_year,enrollment_date,status,created_at,updated_at)
      SELECT base.first_id+candidates.position-1,candidates.student_id,candidates.membership_id,candidates.class_id,
             candidates.school_year,candidates.school_year::text||'-01-01','draft',$2,$2
      FROM candidates CROSS JOIN base
      ON CONFLICT (student_id,school_year) DO NOTHING`, [JSON.stringify(newMemberships), now]);
    await client.query(`INSERT INTO crescer_student_change_history
      (student_id,membership_id,action,actor_user_id,actor_name,before_data,after_data,created_at)
      SELECT item.student_id,item.id,'recovered_membership',NULL,'Recuperacao segura EduClass',NULL,
             jsonb_build_object('class_id',item.class_id,'school_year',item.school_year,'backup_id',$2::bigint),$3::bigint
      FROM jsonb_to_recordset($1::jsonb) AS item(id bigint,student_id bigint,class_id bigint,school_year integer)`, [JSON.stringify(newMemberships), backupId, now]);
    const remaining = await client.query(`SELECT count(*)::int AS total
      FROM crescer_students s
      JOIN crescer_academic_classes c ON c.id=s.current_class_id
      LEFT JOIN crescer_student_memberships m ON m.student_id=s.id AND m.school_year=(c.payload->>'school_year')::integer
      WHERE s.status='active' AND c.payload->>'school_year' ~ '^\\d{4}$'
        AND (c.payload->>'school_year')::integer=ANY($1::int[]) AND m.id IS NULL`, [OFFICIAL_SCHOOL_YEARS]);
    if (Number(remaining.rows[0].total) !== 0) throw new Error('Ainda existem alunos ativos sem vinculo anual depois da recuperacao.');
    await client.query('COMMIT');
    return { recovered: newMemberships.length, backupId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function json(res, status, data) {
  res.status(status).setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  return res.end(JSON.stringify(data));
}

function text(value, limit = 12000) {
  const result = String(value ?? '').trim();
  return result ? result.slice(0, limit) : null;
}

function key(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

function gradeKey(value) {
  return key(value).replace(/infantil iii\b/g, 'infantil 3').replace(/infantil iv\b/g, 'infantil 4').replace(/infantil v\b/g, 'infantil 5').replace(/[ºª°]/g, '').replace(/\s+/g, ' ').trim();
}

function officialGrade(value) {
  return OFFICIAL_GRADES.find(grade => gradeKey(grade) === gradeKey(value)) || null;
}

function requestPath(req) {
  const queryPath = Array.isArray(req.query.path) ? req.query.path.join('/') : String(req.query.path || '');
  const path = queryPath || new URL(req.url || '/', PUBLIC_ORIGIN).pathname;
  const normalized = path.replace(/^\/+/, '').replace(/^api\//, '');
  return `/api/${normalized}`;
}

async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return req.body ? JSON.parse(req.body) : {};
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

function upstreamHeaders(req) {
  const headers = { accept: 'application/json', origin: PUBLIC_ORIGIN };
  if (req.headers.authorization) headers.authorization = req.headers.authorization;
  if (req.headers['x-teacher-assignment-id']) headers['x-teacher-assignment-id'] = req.headers['x-teacher-assignment-id'];
  if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
  return headers;
}

async function upstream(req, path, options = {}) {
  const url = new URL(path, OLD_API);
  if (options.copyQuery !== false) {
    const incoming = new URL(req.url, PUBLIC_ORIGIN);
    for (const [name, value] of incoming.searchParams) if (name !== 'path' && name !== 'target') url.searchParams.append(name, value);
  }
  const response = await fetch(url, {
    method: options.method || req.method,
    headers: upstreamHeaders(req),
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { error: raw || 'Resposta inválida do servidor anterior.' }; }
  return { status: response.status, data, contentType: response.headers.get('content-type') || 'application/json; charset=utf-8' };
}

async function safeUpstream(req, path, options = {}) {
  try {
    return await upstream(req, path, options);
  } catch (error) {
    console.warn(`EduClass upstream indisponível para ${path}:`, error?.message || error);
    return { status: 503, data: { classes: [], subjects: [], users: [], error: 'Fonte legada indisponível.' }, contentType: 'application/json; charset=utf-8' };
  }
}

async function proxy(req, res, path) {
  let outgoingBody;
  if (!['GET', 'HEAD'].includes(req.method)) outgoingBody = await body(req);
  const result = await upstream(req, path, { body: outgoingBody });
  res.status(result.status).setHeader('content-type', result.contentType);
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-educlass-proxy-path', path);
  return res.end(JSON.stringify(result.data));
}

function normalizedUsers(data) {
  return (data.users || []).map(user => {
    const assignments = Array.isArray(user.assignments) ? user.assignments : [];
    const actualUserId = assignments[0]?.user_id || user.id;
    return { ...user, id: Number(actualUserId), assignments };
  });
}

async function migrateLegacyTeacherAssignments(users) {
  const db = await ensureSchema();
  const details = await db.query('SELECT * FROM crescer_teacher_assignment_details');
  const byLegacy = new Map(details.rows.map(item => [Number(item.upstream_assignment_id), item]));
  const now = Date.now();
  for (const user of users || []) {
    if (user.role !== 'Professor') continue;
    for (const legacy of user.assignments || []) {
      const detail = byLegacy.get(Number(legacy.id));
      const classId = Number(detail?.class_id || legacy.class_id);
      const subjectId = Number(detail?.subject_id || legacy.subject_id);
      const schoolYear = Number(detail?.school_year || legacy.school_year);
      if (!classId || !subjectId || !OFFICIAL_SCHOOL_YEARS.includes(schoolYear)) continue;
      const classPayload = { id: classId, name: detail?.class_name || legacy.class_name || detail?.grade_level || legacy.grade_level || `Turma ${classId}`, grade_level: detail?.grade_level || legacy.grade_level || detail?.class_name || legacy.class_name || null, shift: legacy.shift || null, school_year: schoolYear, status: 'active', teacher_name: user.name || null };
      const subjectPayload = { id: subjectId, name: detail?.subject_name || legacy.subject_name || `Disciplina ${subjectId}`, education_stage: detail?.education_stage || legacy.education_stage || '', status: 'active', components: [] };
      await db.query(`INSERT INTO crescer_academic_classes (id,payload,updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (id) DO NOTHING`, [classId, JSON.stringify(classPayload), now]);
      await db.query(`INSERT INTO crescer_academic_subjects (id,payload,updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (id) DO NOTHING`, [subjectId, JSON.stringify(subjectPayload), now]);
      await db.query(`INSERT INTO crescer_teacher_access_assignments
        (legacy_assignment_id,teacher_user_id,class_id,subject_id,school_year,education_stage,can_attendance,can_agenda,status,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)
        ON CONFLICT (teacher_user_id,class_id,subject_id,school_year) DO NOTHING`,
        [Number(legacy.id) || null, Number(user.id), classId, subjectId, schoolYear, String(detail?.education_stage || legacy.education_stage || ''), detail ? Boolean(detail.can_attendance) : legacy.can_attendance !== 0, detail ? Boolean(detail.can_agenda) : legacy.can_agenda !== 0, String(detail?.status || legacy.status || 'active'), now]);
    }
  }
}

async function teacherAccessAssignments(req, userId = null, context = null) {
  const db = await ensureSchema();
  const result = userId
    ? await db.query('SELECT * FROM crescer_teacher_access_assignments WHERE teacher_user_id=$1 ORDER BY school_year,class_id,subject_id,id', [Number(userId)])
    : await db.query('SELECT * FROM crescer_teacher_access_assignments ORDER BY teacher_user_id,school_year,class_id,subject_id,id');
  const academic = context || await academicContext(req);
  return result.rows.map(row => {
    const klass = academic.classes.find(item => Number(item.id) === Number(row.class_id));
    const subject = academic.subjects.find(item => Number(item.id) === Number(row.subject_id));
    return { ...row, id: Number(row.id), user_id: Number(row.teacher_user_id), class_id: Number(row.class_id), subject_id: Number(row.subject_id), school_year: Number(row.school_year), class_name: klass?.name || 'Turma não encontrada', grade_level: klass?.grade_level || klass?.name || null, shift: klass?.shift || null, subject_name: subject?.name || 'Disciplina não encontrada', can_attendance: row.can_attendance ? 1 : 0, can_agenda: row.can_agenda ? 1 : 0 };
  });
}

function attachTeacherAssignments(users, assignments) {
  return users.map(user => ({ ...user, assignments: assignments.filter(item => Number(item.teacher_user_id) === Number(user.id)) }));
}

async function saveTeacherAssignment(req, teacherUserId, input, assignmentId = null, actorId = null) {
  const prepared = await ensureUpstreamTeacherClass(req, input);
  const context = await academicContext(req);
  const klass = context.classes.find(item => Number(item.id) === Number(prepared.classId));
  const subject = context.subjects.find(item => Number(item.id) === Number(prepared.subjectId));
  if (!klass || !subject) throw Object.assign(new Error('Selecione uma turma e uma disciplina existentes.'), { status: 400 });
  if (Number(klass.school_year) !== Number(prepared.schoolYear || klass.school_year)) throw Object.assign(new Error('A turma não pertence ao ano letivo informado.'), { status: 400 });
  const db = await ensureSchema(), now = Date.now(), status = prepared.status === 'inactive' ? 'inactive' : 'active';
  if (assignmentId) {
    const updated = await db.query(`UPDATE crescer_teacher_access_assignments SET class_id=$1,subject_id=$2,school_year=$3,education_stage=$4,can_attendance=$5,can_agenda=$6,status=$7,updated_by=$8,updated_at=$9 WHERE id=$10 AND teacher_user_id=$11 RETURNING id`,
      [Number(klass.id), Number(subject.id), Number(klass.school_year), String(prepared.educationStage || ''), prepared.canAttendance !== false, prepared.canAgenda !== false, status, actorId, now, Number(assignmentId), Number(teacherUserId)]);
    if (!updated.rowCount) throw Object.assign(new Error('Atribuição não encontrada.'), { status: 404 });
    return Number(updated.rows[0].id);
  }
  const inserted = await db.query(`INSERT INTO crescer_teacher_access_assignments
    (teacher_user_id,class_id,subject_id,school_year,education_stage,can_attendance,can_agenda,status,created_by,updated_by,created_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$10)
    ON CONFLICT (teacher_user_id,class_id,subject_id,school_year) DO UPDATE SET education_stage=EXCLUDED.education_stage,can_attendance=EXCLUDED.can_attendance,can_agenda=EXCLUDED.can_agenda,status='active',updated_by=EXCLUDED.updated_by,updated_at=EXCLUDED.updated_at RETURNING id`,
    [Number(teacherUserId), Number(klass.id), Number(subject.id), Number(klass.school_year), String(prepared.educationStage || ''), prepared.canAttendance !== false, prepared.canAgenda !== false, status, actorId, now]);
  return Number(inserted.rows[0].id);
}

async function ensureUpstreamTeacherClass(req, input) {
  if (Number(input.classId) > 0) return input;
  const schoolYear = Number(input.schoolYear), gradeLevel = officialGrade(input.gradeLevel);
  if (!OFFICIAL_SCHOOL_YEARS.includes(schoolYear) || !gradeLevel) throw Object.assign(new Error('Selecione um ano letivo e uma série oficiais.'), { status: 400 });
  const classesResponse = await upstream(req, '/api/classes', { method: 'GET', copyQuery: false });
  if (classesResponse.status !== 200) throw Object.assign(new Error(classesResponse.data.error || 'Não foi possível consultar as séries.'), { status: classesResponse.status });
  const rows = classesResponse.data.classes || [];
  let klass = rows.find(item => Number(item.school_year) === schoolYear && gradeKey(item.name) === gradeKey(gradeLevel));
  if (!klass) {
    const created = await upstream(req, '/api/classes', { method: 'POST', copyQuery: false, body: { name: gradeLevel, gradeLevel, shift: 'Matutino', schoolYear, teacherName: '' } });
    if (created.status >= 300 && created.status !== 409) throw Object.assign(new Error(created.data.error || 'Não foi possível preparar a série.'), { status: created.status });
    if (created.status < 300) klass = { id: created.data.id, name: gradeLevel, grade_level: gradeLevel, school_year: schoolYear };
    else {
      const refreshed = await upstream(req, '/api/classes', { method: 'GET', copyQuery: false });
      klass = (refreshed.data.classes || []).find(item => Number(item.school_year) === schoolYear && gradeKey(item.name) === gradeKey(gradeLevel));
    }
  }
  if (!klass?.id) throw Object.assign(new Error('A série não pôde ser vinculada ao banco de dados.'), { status: 409 });
  return { ...input, classId: Number(klass.id), schoolYear, gradeLevel };
}

async function handleTeacherAssignments(req, res, path) {
  if (path === '/api/users' && req.method === 'GET') {
    await requireUser(req, MANAGER_ROLES);
    const result = await upstream(req, path, { method: 'GET', copyQuery: false });
    if (result.status !== 200) return json(res, result.status, result.data);
    const users = normalizedUsers(result.data);
    await migrateLegacyTeacherAssignments(users);
    return json(res, 200, { ...result.data, users: attachTeacherAssignments(users, await teacherAccessAssignments(req)) });
  }
  if (path === '/api/users' && req.method === 'POST') {
    const actor = await requireUser(req, MANAGER_ROLES);
    let input = await body(req);
    if (String(input.role || '') === 'Professor') input = await ensureUpstreamTeacherClass(req, input);
    const result = await upstream(req, path, { method: 'POST', copyQuery: false, body: input });
    if (result.status < 300 && String(input.role || '') === 'Professor' && Number(input.subjectId)) await saveTeacherAssignment(req, Number(result.data.id), input, null, Number(actor.id));
    return json(res, result.status, result.data);
  }
  const collectionMatch = path.match(/^\/api\/users\/(\d+)\/assignments$/);
  if (collectionMatch && req.method === 'POST') {
    const actor = await requireUser(req, MANAGER_ROLES);
    const id = await saveTeacherAssignment(req, Number(collectionMatch[1]), await body(req), null, Number(actor.id));
    return json(res, 201, { ok: true, id });
  }
  const match = path.match(/^\/api\/teacher-assignments\/(\d+)$/);
  if (!match || req.method !== 'PUT') return null;
  const actor = await requireUser(req, MANAGER_ROLES);
  const rawInput = await body(req);
  if (rawInput.classId === undefined && rawInput.educationStage === undefined && rawInput.subjectId === undefined) {
    const db = await ensureSchema();
    const result = await db.query('UPDATE crescer_teacher_access_assignments SET status=$1,updated_by=$2,updated_at=$3 WHERE id=$4 RETURNING id', [rawInput.status === 'inactive' ? 'inactive' : 'active', Number(actor.id), Date.now(), Number(match[1])]);
    return result.rowCount ? json(res, 200, { ok: true, id: Number(match[1]) }) : json(res, 404, { error: 'Atribuição não encontrada.' });
  }
  const db = await ensureSchema();
  const current = await db.query('SELECT teacher_user_id FROM crescer_teacher_access_assignments WHERE id=$1', [Number(match[1])]);
  if (!current.rowCount) return json(res, 404, { error: 'Atribuição não encontrada.' });
  const id = await saveTeacherAssignment(req, Number(current.rows[0].teacher_user_id), rawInput, Number(match[1]), Number(actor.id));
  return json(res, 200, { ok: true, id });
}

async function handleTeacherSession(req, res, path) {
  if (path !== '/api/session' || req.method !== 'GET') return null;
  const result = await upstream(req, path, { method: 'GET', copyQuery: false });
  if (result.status !== 200 || !result.data.user || result.data.user.role !== 'Professor') return json(res, result.status, result.data);
  const identity = { ...result.data.user, id: Number(result.data.user.id) };
  await migrateLegacyTeacherAssignments([identity]);
  const user = { ...identity, assignments: await teacherAccessAssignments(req, identity.id) };
  const selectedId = Number(req.headers['x-teacher-assignment-id'] || user.assignment?.id || user.assignments?.[0]?.id || 0);
  user.assignment = user.assignments.find(item => Number(item.id) === selectedId && item.status === 'active') || user.assignments.find(item => item.status === 'active') || null;
  return json(res, 200, { ...result.data, user });
}

async function requireUser(req, roles) {
  const session = await upstream(req, '/api/session', { method: 'GET', copyQuery: false });
  if (session.status !== 200 || !session.data.user) throw Object.assign(new Error('Sua sessão expirou. Entre novamente.'), { status: 401 });
  let user = session.data.user;
  if (user.role === 'Professor') {
    user = { ...user, id: Number(user.id) };
    await migrateLegacyTeacherAssignments([user]);
    user.assignments = await teacherAccessAssignments(req, user.id);
    const selectedId = Number(req.headers['x-teacher-assignment-id'] || user.assignment?.id || user.assignments?.[0]?.id || 0);
    user.assignment = user.assignments.find(item => Number(item.id) === selectedId && item.status === 'active') || user.assignments.find(item => item.status === 'active') || null;
  }
  if (roles && !roles.has(user.role)) throw Object.assign(new Error('Seu perfil não possui acesso a esta função.'), { status: 403 });
  return user;
}

async function academicContext(req) {
  const [classResponse, configResponse] = await Promise.all([
    safeUpstream(req, '/api/classes', { method: 'GET', copyQuery: false }),
    safeUpstream(req, '/api/academic-config', { method: 'GET', copyQuery: false }),
  ]);
  const db = await ensureSchema(), now = Date.now();
  for (const item of classResponse.status === 200 ? classResponse.data.classes || [] : []) if (Number(item.id)) await db.query(`INSERT INTO crescer_academic_classes (id,payload,updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=EXCLUDED.updated_at`, [Number(item.id), JSON.stringify(item), now]);
  for (const item of configResponse.status === 200 ? configResponse.data.subjects || [] : []) if (Number(item.id)) await db.query(`INSERT INTO crescer_academic_subjects (id,payload,updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=EXCLUDED.updated_at`, [Number(item.id), JSON.stringify(item), now]);
  const [cachedClasses,cachedSubjects] = await Promise.all([db.query('SELECT payload FROM crescer_academic_classes ORDER BY id'),db.query('SELECT payload FROM crescer_academic_subjects ORDER BY id')]);
  return { classes: cachedClasses.rows.map(row => row.payload), subjects: cachedSubjects.rows.map(row => row.payload) };
}

async function handleAcademicCatalog(req, res, path) {
  if (req.method !== 'GET' || !['/api/classes','/api/academic-config'].includes(path)) return null;
  const user = await requireUser(req, PEDAGOGICAL_ROLES), context = await academicContext(req);
  if (path === '/api/classes') {
    const allowed = new Set((user.assignments || []).filter(item => item.status === 'active').map(item => Number(item.class_id)));
    const classes = user.role === 'Professor' ? context.classes.filter(item => allowed.has(Number(item.id))) : context.classes;
    return json(res, 200, { classes });
  }
  if (user.role !== 'Professor') return json(res, 200, { subjects: context.subjects });
  const allowed = new Set((user.assignments || []).filter(item => item.status === 'active').map(item => Number(item.subject_id)));
  return json(res, 200, { subjects: context.subjects.filter(item => allowed.has(Number(item.id))) });
}

function decorateAgenda(row, context) {
  const klass = context.classes.find(item => Number(item.id) === Number(row.class_id));
  const subjectIds = [...new Set((Array.isArray(row.subject_ids) && row.subject_ids.length ? row.subject_ids : row.subject_id ? [row.subject_id] : []).map(Number).filter(Boolean))];
  const subjects = subjectIds.map(id => context.subjects.find(item => Number(item.id) === id)).filter(Boolean);
  return {
    ...row,
    id: -Number(row.id),
    class_name: klass?.name || 'Turma removida',
    school_year: klass?.school_year || null,
    grade_level: klass?.grade_level || null,
    shift: klass?.shift || null,
    subject_ids: subjectIds,
    subject_names: subjects.map(subject => subject.name),
    subjects: subjects.map(subject => ({ id: Number(subject.id), name: subject.name })),
    subject: subjects.map(subject => subject.name).join(', ') || 'Sem disciplina',
    materials: Array.isArray(row.materials) ? row.materials : [],
    no_agenda: row.no_agenda ? 1 : 0,
    status: row.agenda_status || row.status || 'Concluída',
    agenda_source: 'local',
  };
}

function agendaSnapshot(row) {
  if (!row) return null;
  const fields = ['id','agenda_date','class_id','class_name','school_year','grade_level','subject_id','subject_ids','subject_names','subject_component','teacher_name','content','materials','notes','no_agenda','status','created_by','created_by_name','updated_by','updated_by_name','created_at','updated_at'];
  return Object.fromEntries(fields.map(field => [field, row[field] ?? null]));
}

async function recordAgendaHistory(db, source, agendaId, action, user, beforeData = null, afterData = null) {
  await db.query('INSERT INTO crescer_agenda_history (agenda_source,agenda_id,action,actor_id,actor_name,before_data,after_data,created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)', [source, Number(agendaId), action, Number(user.id), user.name, beforeData ? JSON.stringify(agendaSnapshot(beforeData)) : null, afterData ? JSON.stringify(agendaSnapshot(afterData)) : null, Date.now()]);
}

function canChangeAgenda(user, agenda) {
  if (MANAGER_ROLES.has(user.role)) return true;
  if (user.role !== 'Professor') return false;
  return canAccessAgenda(user.assignments || [], agenda);
}

async function allAgendas(req, context, user) {
  const [oldResponse, localResult, tombstoneResult, overrideResult] = await Promise.all([
    upstream(req, '/api/agendas', { method: 'GET', copyQuery: false }),
    ensureSchema().then(db => db.query('SELECT * FROM crescer_agendas ORDER BY agenda_date DESC, id DESC')),
    ensureSchema().then(db => db.query('SELECT upstream_agenda_id FROM crescer_agenda_tombstones')),
    ensureSchema().then(db => db.query('SELECT upstream_agenda_id,payload FROM crescer_agenda_upstream_overrides')),
  ]);
  if (oldResponse.status === 401) throw Object.assign(new Error(oldResponse.data.error || 'Acesso negado.'), { status: oldResponse.status });
  const tombstones = new Set(tombstoneResult.rows.map(item => Number(item.upstream_agenda_id)));
  const overrides = new Map(overrideResult.rows.map(item => [Number(item.upstream_agenda_id), item.payload]));
  const oldRows = oldResponse.status === 200 ? (oldResponse.data.agendas || []).filter(item => !tombstones.has(Number(item.id))).map(item => ({ ...item, ...(overrides.get(Number(item.id)) || {}), id: Number(item.id), status: overrides.get(Number(item.id))?.status || item.status || 'Concluída', agenda_source: 'upstream' })) : [];
  let localRows = localResult.rows.map(row => decorateAgenda(row, context));
  let visibleOldRows = oldRows;
  if (user.role === 'Professor') {
    const allowed = row => canAccessAgenda(user.assignments || [], row);
    localRows = localRows.filter(allowed);
    visibleOldRows = oldRows.filter(allowed);
  }
  return [...localRows, ...visibleOldRows].sort((a, b) => String(b.agenda_date).localeCompare(String(a.agenda_date)) || Number(b.updated_at || 0) - Number(a.updated_at || 0));
}

async function handleAgendas(req, res, path) {
  const user = await requireUser(req, PEDAGOGICAL_ROLES);
  const context = await academicContext(req);
  if (path === '/api/agendas' && req.method === 'GET') return json(res, 200, { agendas: await allAgendas(req, context, user) });

  if (path === '/api/agenda-history' && req.method === 'GET') {
    if (!MANAGER_ROLES.has(user.role)) return json(res, 403, { error: 'O histórico completo é exclusivo da Gestão Escolar.' });
    const db = await ensureSchema();
    const result = await db.query('SELECT id,agenda_source,agenda_id,action,actor_id,actor_name,before_data,after_data,created_at FROM crescer_agenda_history ORDER BY created_at DESC,id DESC LIMIT 1000');
    return json(res, 200, { history: result.rows });
  }

  if (path === '/api/agenda-status' && req.method === 'GET') {
    const date = String(req.query.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(res, 400, { error: 'Informe uma data válida.' });
    const agendas = (await allAgendas(req, context, user)).filter(item => item.agenda_date === date);
    const allowedClasses = visibleClassIds(user.assignments || [], 'can_agenda');
    const visibleClasses = context.classes.filter(item => item.status !== 'inactive' && (user.role !== 'Professor' || allowedClasses.has(Number(item.id))));
    const statuses = visibleClasses.map(klass => {
      const rows = agendas.filter(item => Number(item.class_id) === Number(klass.id));
      const withAgenda = rows.some(item => !Number(item.no_agenda));
      const noAgenda = rows.some(item => Number(item.no_agenda));
      const users = [...new Set(rows.map(item => item.created_by_name).filter(Boolean))];
      return { ...klass, status: withAgenda ? 'with_agenda' : noAgenda ? 'no_agenda' : 'no_record', record_count: rows.length, recorded_by_names: users.join(', '), last_updated_at: rows.reduce((last, item) => Math.max(last, Number(item.updated_at || item.created_at || 0)), 0) || null };
    });
    return json(res, 200, { date, statuses });
  }

  const historyMatch = path.match(/^\/api\/agendas\/(-?\d+)\/history$/);
  if (historyMatch && req.method === 'GET') {
    if (!MANAGER_ROLES.has(user.role)) return json(res, 403, { error: 'O histórico completo é exclusivo da Gestão Escolar.' });
    const rawId = Number(historyMatch[1]), source = rawId < 0 ? 'local' : 'upstream', agendaId = Math.abs(rawId), db = await ensureSchema();
    const result = await db.query('SELECT id,action,actor_id,actor_name,before_data,after_data,created_at FROM crescer_agenda_history WHERE agenda_source=$1 AND agenda_id=$2 ORDER BY created_at DESC,id DESC', [source, agendaId]);
    return json(res, 200, { history: result.rows });
  }

  const match = path.match(/^\/api\/agendas\/(-?\d+)$/);
  if (match && Number(match[1]) > 0 && (req.method === 'PUT' || req.method === 'DELETE')) {
    const agendaId = Number(match[1]), db = await ensureSchema(), before = (await allAgendas(req, context, user)).find(item => Number(item.id) === agendaId);
    if (!before) return json(res, 404, { error: 'Agenda não encontrada ou já excluída.' });
    if (!canChangeAgenda(user, before)) return json(res, 403, { error: 'Sua conta não possui autorização para modificar esta agenda.' });
    if (req.method === 'DELETE') {
      const deleted = await upstream(req, path, { method: 'DELETE', copyQuery: false, body: {} });
      if (deleted.status >= 300 && deleted.status !== 404) return json(res, deleted.status, deleted.data);
      await db.query(`INSERT INTO crescer_agenda_tombstones (upstream_agenda_id,deleted_by,deleted_by_name,deleted_at,snapshot) VALUES ($1,$2,$3,$4,$5::jsonb)
        ON CONFLICT (upstream_agenda_id) DO UPDATE SET deleted_by=EXCLUDED.deleted_by,deleted_by_name=EXCLUDED.deleted_by_name,deleted_at=EXCLUDED.deleted_at,snapshot=EXCLUDED.snapshot`, [agendaId, Number(user.id), user.name, Date.now(), JSON.stringify(agendaSnapshot(before))]);
      await db.query('DELETE FROM crescer_agenda_upstream_overrides WHERE upstream_agenda_id=$1', [agendaId]);
      await recordAgendaHistory(db, 'upstream', agendaId, 'delete', user, before, null);
      return json(res, 200, { ok: true, permanentlyDeleted: true });
    }
    const input = await body(req), updated = await upstream(req, path, { method: 'PUT', copyQuery: false, body: input });
    if (updated.status >= 300) return json(res, updated.status, updated.data);
    const after = { ...before, agenda_date: String(input.date || before.agenda_date), class_id: Number(input.classId || before.class_id), subject_id: Number(input.subjectId) || null, subject_ids: Array.isArray(input.subjectIds) ? input.subjectIds.map(Number).filter(Boolean) : before.subject_ids, subject_component: text(input.subjectComponent, 240), teacher_name: text(input.teacherName, 240) || before.teacher_name, content: input.noAgenda ? 'Não tem agenda' : text(input.agenda) || 'Agenda registrada', materials: input.noAgenda ? [] : Array.isArray(input.materials) ? input.materials : before.materials, notes: text(input.notes), no_agenda: input.noAgenda ? 1 : 0, status: text(input.status, 40) || before.status || 'Concluída', updated_by: Number(user.id), updated_by_name: user.name, updated_at: Date.now() };
    await db.query(`INSERT INTO crescer_agenda_upstream_overrides (upstream_agenda_id,payload,updated_by,updated_by_name,updated_at) VALUES ($1,$2::jsonb,$3,$4,$5)
      ON CONFLICT (upstream_agenda_id) DO UPDATE SET payload=EXCLUDED.payload,updated_by=EXCLUDED.updated_by,updated_by_name=EXCLUDED.updated_by_name,updated_at=EXCLUDED.updated_at`, [agendaId, JSON.stringify(agendaSnapshot(after)), Number(user.id), user.name, after.updated_at]);
    await recordAgendaHistory(db, 'upstream', agendaId, 'update', user, before, after);
    return json(res, 200, { ok: true, id: agendaId, agenda: after });
  }
  if (match && Number(match[1]) > 0) return proxy(req, res, path);
  if (!((path === '/api/agendas' && req.method === 'POST') || (match && req.method === 'PUT') || (match && req.method === 'DELETE'))) return null;
  const db = await ensureSchema();
  const localId = match ? Math.abs(Number(match[1])) : 0;
  if (req.method === 'DELETE') {
    const existing = await db.query('SELECT * FROM crescer_agendas WHERE id=$1', [localId]);
    if (!existing.rowCount) return json(res, 404, { error: 'Agenda não encontrada.' });
    const before = decorateAgenda(existing.rows[0], context);
    if (!canChangeAgenda(user, before)) return json(res, 403, { error: 'Sua conta não possui autorização para excluir esta agenda.' });
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO crescer_agenda_history (agenda_source,agenda_id,action,actor_id,actor_name,before_data,after_data,created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,NULL,$7)', ['local', localId, 'delete', Number(user.id), user.name, JSON.stringify(agendaSnapshot(before)), Date.now()]);
      const deleted = await client.query('DELETE FROM crescer_agendas WHERE id=$1 RETURNING id', [localId]);
      if (!deleted.rowCount) throw Object.assign(new Error('Agenda não encontrada.'), { status: 404 });
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    return json(res, 200, { ok: true, permanentlyDeleted: true });
  }

  const input = await body(req);
  const agendaDate = String(input.date || '').slice(0, 10);
  const classId = Number(input.classId);
  const subjectIds = [...new Set((Array.isArray(input.subjectIds) ? input.subjectIds : [input.subjectId]).map(Number).filter(value => Number.isInteger(value) && value > 0))];
  const subjectId = subjectIds[0] || null;
  const noAgenda = Boolean(input.noAgenda);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(agendaDate) || !classId) return json(res, 400, { error: 'Informe a data e a turma.' });
  const klass = context.classes.find(item => Number(item.id) === classId);
  if (!klass) return json(res, 400, { error: 'Turma não encontrada.' });
  if (user.role === 'Professor') {
    const assignments = (user.assignments || (user.assignment ? [user.assignment] : [])).filter(item => Number(item.class_id) === classId && Number(item.can_agenda));
    if (!assignments.length) return json(res, 403, { error: 'Sua conta não possui acesso a esta turma ou à Agenda Escolar.' });
    const permitted = new Set(assignments.map(item => Number(item.subject_id)).filter(Boolean));
    if (subjectIds.some(id => !permitted.has(id))) return json(res, 403, { error: 'Sua conta não possui acesso a uma das disciplinas selecionadas.' });
  }

  const existing = (await allAgendas(req, context, user)).filter(item => item.agenda_date === agendaDate && Number(item.class_id) === classId && Number(item.id) !== -localId);
  if (noAgenda && existing.length) return json(res, 409, { error: 'Já existe uma agenda registrada para esta turma e data.' });
  if (!noAgenda && existing.some(item => Number(item.no_agenda))) return json(res, 409, { error: 'Esta turma e data estão marcadas como “Não tem agenda”. Edite o registro existente.' });

  const content = noAgenda ? 'Não tem agenda' : text(input.agenda) || 'Agenda registrada';
  const materials = noAgenda ? [] : (Array.isArray(input.materials) ? input.materials.map(item => String(item).slice(0, 240)).slice(0, 30) : []);
  const agendaStatus = ['Rascunho', 'Concluída', 'Arquivada'].includes(String(input.status || '')) ? String(input.status) : 'Concluída';
  const now = Date.now();
  const values = [agendaDate, classId, subjectId, JSON.stringify(subjectIds), subjectIds.length === 1 ? text(input.subjectComponent, 240) : null, text(input.teacherName, 240) || klass.teacher_name || user.name, content, JSON.stringify(materials), text(input.notes), noAgenda, agendaStatus];
  if (localId) {
    const beforeResult = await db.query('SELECT * FROM crescer_agendas WHERE id=$1', [localId]);
    if (!beforeResult.rowCount) return json(res, 404, { error: 'Agenda não encontrada.' });
    const before = decorateAgenda(beforeResult.rows[0], context);
    if (!canChangeAgenda(user, before)) return json(res, 403, { error: 'Sua conta não possui autorização para editar esta agenda.' });
    const updated = await db.query(`UPDATE crescer_agendas SET agenda_date=$1,class_id=$2,subject_id=$3,subject_ids=$4::jsonb,subject_component=$5,teacher_name=$6,content=$7,materials=$8::jsonb,notes=$9,no_agenda=$10,agenda_status=$11,updated_by=$12,updated_by_name=$13,updated_at=$14 WHERE id=$15 RETURNING *`, [...values, Number(user.id), user.name, now, localId]);
    if (!updated.rowCount) return json(res, 404, { error: 'Agenda não encontrada.' });
    const after = decorateAgenda(updated.rows[0], context);
    await recordAgendaHistory(db, 'local', localId, 'update', user, before, after);
    return json(res, 200, { ok: true, id: -localId, agenda: after });
  }
  const inserted = await db.query(`INSERT INTO crescer_agendas (agenda_date,class_id,subject_id,subject_ids,subject_component,teacher_name,content,materials,notes,no_agenda,agenda_status,created_by,created_by_name,updated_by,updated_by_name,created_at,updated_at) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$12,$13,$14,$14) RETURNING *`, [...values, Number(user.id), user.name, now]);
  const saved = decorateAgenda(inserted.rows[0], context);
  await recordAgendaHistory(db, 'local', Number(inserted.rows[0].id), 'create', user, null, saved);
  return json(res, 201, { ok: true, id: -Number(inserted.rows[0].id), agenda: saved });
}

async function handleAgendaReports(req, res, path) {
  if (path !== '/api/report-agendas' || req.method !== 'GET') return null;
  const user = await requireUser(req, MANAGER_ROLES), context = await academicContext(req);
  const from = String(req.query.from || '').slice(0, 10), to = String(req.query.to || '').slice(0, 10);
  const classId = Number(req.query.class_id || 0), subjectId = Number(req.query.subject_id || 0), schoolYear = Number(req.query.school_year || 0);
  const teacher = String(req.query.teacher || '').trim().toLocaleLowerCase('pt-BR');
  if ((from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) || (from && to && from > to)) return json(res, 400, { error: 'O período informado é inválido.' });
  let entries = await allAgendas(req, context, user);
  entries = entries.filter(item => {
    const ids = [...(Array.isArray(item.subject_ids) ? item.subject_ids : []), ...(Array.isArray(item.subjects) ? item.subjects.map(subject => subject.id) : []), item.subject_id].map(Number).filter(Boolean);
    const klass = context.classes.find(candidate => Number(candidate.id) === Number(item.class_id));
    if (from && String(item.agenda_date) < from) return false;
    if (to && String(item.agenda_date) > to) return false;
    if (classId && Number(item.class_id) !== classId) return false;
    if (subjectId && !ids.includes(subjectId)) return false;
    if (schoolYear && Number(item.school_year || klass?.school_year) !== schoolYear) return false;
    if (teacher && String(item.teacher_name || item.created_by_name || '').trim().toLocaleLowerCase('pt-BR') !== teacher) return false;
    return true;
  }).sort((a, b) => String(a.agenda_date).localeCompare(String(b.agenda_date)) || Number(a.id) - Number(b.id));
  return json(res, 200, { entries, filters: { from: from || null, to: to || null, classId: classId || null, subjectId: subjectId || null, schoolYear: schoolYear || null, teacher: teacher || null } });
}

async function nextLocalId(db, table) {
  const result = await db.query(`SELECT GREATEST(COALESCE(MAX(id),0)+1,1000000000) AS id FROM ${table}`);
  return Number(result.rows[0].id);
}

async function syncUpstreamStudents(req, db) {
  const result = await upstream(req, '/api/students', { method: 'GET', copyQuery: false });
  if (result.status === 401 || result.status === 403) throw Object.assign(new Error(result.data.error || 'Acesso negado.'), { status: result.status });
  if (result.status !== 200) return;
  const now = Date.now();
  for (const row of result.data.students || []) {
    const studentId = Number(row.id);
    if (!studentId) continue;
    await db.query(`INSERT INTO crescer_students (id,registration,name,birth_date,guardian_name,guardian_phone,mother_name,father_name,guardian_email,address,enrollment_notes,current_class_id,status,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14) ON CONFLICT DO NOTHING`,
      [studentId, row.registration || `ALUNO-${studentId}`, row.name || 'Aluno', row.birth_date || null, row.guardian_name || null, row.guardian_phone || null, row.mother_name || null, row.father_name || null, row.guardian_email || null, row.address || null, row.enrollment_notes || null, Number(row.current_class_id || row.class_id) || null, row.status || 'active', Number(row.created_at) || now]);
    const year = Number(row.school_year), classId = Number(row.membership_class_id || row.class_id), membershipId = Number(row.membership_id);
    if (OFFICIAL_SCHOOL_YEARS.includes(year) && classId) {
      const id = membershipId || await nextLocalId(db, 'crescer_student_memberships');
      await db.query(`INSERT INTO crescer_student_memberships (id,student_id,class_id,school_year,is_current,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6) ON CONFLICT (student_id,school_year) DO NOTHING`, [id, studentId, classId, year, Boolean(Number(row.is_current)), Number(row.membership_created_at || row.created_at) || now]);
    }
  }
  await recoverMissingStudentLinks(db);
}

function studentOutput(row, context) {
  const klass = context.classes.find(item => Number(item.id) === Number(row.class_id));
  return {
    id: Number(row.id), membership_id: Number(row.membership_id), name: row.name,
    birth_date: row.birth_date, guardian_name: row.guardian_name, guardian_phone: row.guardian_phone,
    mother_name: row.mother_name, father_name: row.father_name, guardian_email: row.guardian_email,
    address: row.address, enrollment_notes: row.enrollment_notes, current_class_id: Number(row.current_class_id) || null,
    membership_class_id: Number(row.class_id), class_id: Number(row.class_id), class_name: klass?.name || 'Turma removida',
    grade_level: klass?.grade_level || klass?.name || null, shift: klass?.shift || null, school_year: Number(row.school_year),
    is_current: row.is_current ? 1 : 0, status: row.status, created_at: Number(row.created_at), updated_at: Number(row.updated_at),
  };
}

function withoutStudentRegistration(value) {
  if (Array.isArray(value)) return value.map(withoutStudentRegistration);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'registration').map(([key, item]) => [key, withoutStudentRegistration(item)]));
}

async function studentRows(db, context, filters = {}) {
  const values = [], where = filters.includeInactive ? ['TRUE'] : [`s.status <> 'inactive'`];
  if (filters.year) { values.push(Number(filters.year)); where.push(`m.school_year=$${values.length}`); }
  if (filters.classId) { values.push(Number(filters.classId)); where.push(`m.class_id=$${values.length}`); }
  const result = await db.query(`SELECT s.*,m.id AS membership_id,m.class_id,m.school_year,m.is_current,m.created_at AS membership_created_at
    FROM crescer_students s JOIN crescer_student_memberships m ON m.student_id=s.id WHERE ${where.join(' AND ')} ORDER BY m.school_year DESC,s.name`, values);
  return result.rows.map(row => studentOutput(row, context));
}

function attendanceAssignment(user, classId) {
  if (user.role !== 'Professor') return null;
  return findAssignment(user.assignments || [], { classId, selectedId: user.assignment?.id, capability: 'can_attendance' });
}

async function handleAttendance(req, res, path) {
  if (path !== '/api/attendance') return null;
  const user = await requireUser(req, PEDAGOGICAL_ROLES), db = await ensureSchema(), context = await academicContext(req);
  if (MANAGER_ROLES.has(user.role)) await syncUpstreamStudents(req, db);
  const input = req.method === 'POST' ? await body(req) : {};
  const date = String(input.date || req.query.date || '').slice(0, 10), classId = Number(input.classId || req.query.class_id);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !classId) return json(res, 400, { error: 'Informe a data e a turma.' });
  const klass = context.classes.find(item => Number(item.id) === classId);
  if (!klass) return json(res, 404, { error: 'Turma não encontrada.' });
  const assignment = attendanceAssignment(user, classId);
  if (user.role === 'Professor' && !assignment) return json(res, 403, { error: 'Sua conta não possui atribuição ativa para registrar a frequência desta turma.' });
  const pupils = await studentRows(db, context, { year: Number(klass.school_year), classId });
  if (req.method === 'GET') {
    const values = [date, classId];
    let assignmentWhere = '';
    if (assignment) { values.push(Number(assignment.id)); assignmentWhere = ` AND assignment_id=$${values.length}`; }
    const saved = await db.query(`SELECT DISTINCT ON (student_id) * FROM crescer_attendance_records WHERE attendance_date=$1 AND class_id=$2${assignmentWhere} ORDER BY student_id,updated_at DESC,id DESC`, values);
    const byStudent = new Map(saved.rows.map(row => [Number(row.student_id), row]));
    return json(res, 200, { assignmentId: assignment?.id || null, records: pupils.map(student => { const row = byStudent.get(Number(student.id)); return { student_id: Number(student.id), name: student.name, status: row?.status || 'present', notes: row?.notes || '' }; }) });
  }
  if (req.method !== 'POST') return null;
  if (!Array.isArray(input.records)) return json(res, 400, { error: 'Envie a lista de frequência dos alunos.' });
  const allowedStudents = new Set(pupils.map(student => Number(student.id))), validStatuses = new Set(['present','absent','late','justified']);
  for (const record of input.records) if (!allowedStudents.has(Number(record.studentId)) || !validStatuses.has(String(record.status))) return json(res, 400, { error: 'A frequência contém aluno ou situação inválida para esta turma.' });
  const client = await db.connect(), now = Date.now();
  try {
    await client.query('BEGIN');
    for (const record of input.records) {
      if (assignment) {
        await client.query(`INSERT INTO crescer_attendance_records (attendance_date,class_id,student_id,subject_id,school_year,assignment_id,teacher_user_id,teacher_name,status,notes,created_at,updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
          ON CONFLICT (attendance_date,student_id,assignment_id) DO UPDATE SET status=EXCLUDED.status,notes=EXCLUDED.notes,teacher_user_id=EXCLUDED.teacher_user_id,teacher_name=EXCLUDED.teacher_name,updated_at=EXCLUDED.updated_at`,
          [date,classId,Number(record.studentId),Number(assignment.subject_id)||null,Number(klass.school_year),Number(assignment.id),Number(user.id),user.name,String(record.status),text(record.notes,1000),now]);
      } else {
        const updated = await client.query(`UPDATE crescer_attendance_records SET status=$1,notes=$2,teacher_user_id=$3,teacher_name=$4,updated_at=$5 WHERE attendance_date=$6 AND class_id=$7 AND student_id=$8 AND assignment_id IS NULL`, [String(record.status),text(record.notes,1000),Number(user.id),user.name,now,date,classId,Number(record.studentId)]);
        if (!updated.rowCount) await client.query(`INSERT INTO crescer_attendance_records (attendance_date,class_id,student_id,subject_id,school_year,assignment_id,teacher_user_id,teacher_name,status,notes,created_at,updated_at) VALUES ($1,$2,$3,NULL,$4,NULL,$5,$6,$7,$8,$9,$9)`, [date,classId,Number(record.studentId),Number(klass.school_year),Number(user.id),user.name,String(record.status),text(record.notes,1000),now]);
      }
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  return json(res, 200, { ok: true, saved: input.records.length, assignmentId: assignment?.id || null });
}

async function recordStudentHistory(db, studentId, membershipId, action, user, beforeData, afterData) {
  await db.query('INSERT INTO crescer_student_change_history (student_id,membership_id,action,actor_user_id,actor_name,before_data,after_data,created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)', [studentId, membershipId || null, action, Number(user.id), user.name, beforeData ? JSON.stringify(beforeData) : null, afterData ? JSON.stringify(afterData) : null, Date.now()]);
}

async function createAnnualEnrollment(db, studentId, membershipId, classId, schoolYear, now) {
  const id = await nextLocalId(db, 'crescer_student_annual_enrollments');
  await db.query(`INSERT INTO crescer_student_annual_enrollments (id,student_id,membership_id,class_id,school_year,enrollment_date,status,created_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$7) ON CONFLICT (student_id,school_year) DO NOTHING`, [id, studentId, membershipId, classId, schoolYear, `${schoolYear}-01-01`, now]);
}

async function handleStudents(req, res, path) {
  const user = await requireUser(req, PEDAGOGICAL_ROLES), db = await ensureSchema(), context = await academicContext(req);
  if (MANAGER_ROLES.has(user.role)) await syncUpstreamStudents(req, db);
  if (path === '/api/school-years' && req.method === 'GET') {
    const counts = await db.query(`SELECT m.school_year,COUNT(DISTINCT m.class_id)::int AS classes_count,COUNT(DISTINCT m.student_id)::int AS students_count,COUNT(e.id)::int AS enrollments_count FROM crescer_student_memberships m LEFT JOIN crescer_student_annual_enrollments e ON e.membership_id=m.id GROUP BY m.school_year`);
    const byYear = new Map(counts.rows.map(row => [Number(row.school_year), row]));
    return json(res, 200, { years: OFFICIAL_SCHOOL_YEARS.map(year => ({ year, label: String(year), status: 'active', classes_count: context.classes.filter(item => Number(item.school_year) === year && item.status !== 'inactive').length, students_count: byYear.get(year)?.students_count || 0, enrollments_count: byYear.get(year)?.enrollments_count || 0 })) });
  }
  if (path === '/api/students' && req.method === 'GET') {
    let rows = await studentRows(db, context, { year: req.query.school_year, classId: req.query.class_id });
    if (user.role === 'Professor') {
      const allowed = new Set((user.assignments || []).filter(item => item.status !== 'inactive').map(item => Number(item.class_id)));
      rows = rows.filter(item => allowed.has(Number(item.class_id)));
    }
    return json(res, 200, { students: rows });
  }
  const historyMatch = path.match(/^\/api\/students\/(\d+)\/history$/);
  if (historyMatch && req.method === 'GET') {
    if (!MANAGER_ROLES.has(user.role)) return json(res, 403, { error: 'Somente a Gestão Escolar pode consultar o histórico completo do aluno.' });
    const studentId = Number(historyMatch[1]);
    let academic = await studentRows(db, context, { includeInactive: true }); academic = academic.filter(item => item.id === studentId);
    const changes = await db.query('SELECT id,action,actor_user_id,actor_name,before_data,after_data,created_at FROM crescer_student_change_history WHERE student_id=$1 ORDER BY created_at DESC,id DESC', [studentId]);
    return json(res, 200, { history: academic, changes: withoutStudentRegistration(changes.rows) });
  }
  if (!MANAGER_ROLES.has(user.role)) return json(res, 403, { error: 'Somente a Gestão Escolar pode alterar cadastros de alunos.' });
  if (path === '/api/students' && req.method === 'POST') {
    const input = await body(req), classId = Number(input.classId);
    const klass = context.classes.find(item => Number(item.id) === classId && item.status !== 'inactive'), schoolYear = Number(klass?.school_year);
    if (!klass) return json(res, 400, { error: 'Selecione uma turma ativa para concluir o cadastro.' });
    if (!OFFICIAL_SCHOOL_YEARS.includes(schoolYear)) return json(res, 400, { error: 'A turma selecionada precisa estar vinculada a 2026, 2027, 2028 ou 2029.' });
    const now = Date.now(), existingId = Number(input.existingStudentId);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [2026120102]);
      if (existingId) {
        const found = await client.query('SELECT * FROM crescer_students WHERE id=$1', [existingId]);
        if (!found.rowCount) throw Object.assign(new Error('Aluno existente não encontrado.'), { status: 404 });
        const duplicate = await client.query('SELECT id FROM crescer_student_memberships WHERE student_id=$1 AND school_year=$2', [existingId, schoolYear]);
        if (duplicate.rowCount) throw Object.assign(new Error('Este aluno já possui vínculo neste ano letivo.'), { status: 409 });
        const membershipId = await nextLocalId(client, 'crescer_student_memberships');
        await client.query('UPDATE crescer_student_memberships SET is_current=FALSE,updated_at=$2 WHERE student_id=$1', [existingId, now]);
        await client.query('INSERT INTO crescer_student_memberships (id,student_id,class_id,school_year,is_current,created_at,updated_at) VALUES ($1,$2,$3,$4,TRUE,$5,$5)', [membershipId, existingId, classId, schoolYear, now]);
        await client.query('UPDATE crescer_students SET current_class_id=$1,updated_by=$2,updated_at=$3 WHERE id=$4', [classId, Number(user.id), now, existingId]);
        await createAnnualEnrollment(client, existingId, membershipId, classId, schoolYear, now);
        await recordStudentHistory(client, existingId, membershipId, 'year_linked', user, null, { class_id: classId, school_year: schoolYear });
        await client.query('COMMIT');
        return json(res, 201, { ok: true, saved: true, id: existingId, membershipId, classId, schoolYear });
      }
      const name = text(input.name, 500), motherName = text(input.motherName, 500), fatherName = text(input.fatherName, 500), guardianPhone = text(input.guardianPhone, 120);
      if (!name || !motherName || !fatherName || !guardianPhone) throw Object.assign(new Error('Informe o nome do aluno, o nome do pai, o nome da mãe e o telefone para contato.'), { status: 400 });
      const studentId = await nextLocalId(client, 'crescer_students'), membershipId = await nextLocalId(client, 'crescer_student_memberships');
      const internalStudentKey = `SYS-${studentId}`;
      await client.query(`INSERT INTO crescer_students (id,registration,name,birth_date,guardian_name,guardian_phone,mother_name,father_name,guardian_email,address,enrollment_notes,current_class_id,status,created_by,updated_by,created_at,updated_at)
        VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,NULL,NULL,NULL,$8,'active',$9,$9,$10,$10)`, [studentId, internalStudentKey, name, motherName || fatherName, guardianPhone, motherName, fatherName, classId, Number(user.id), now]);
      await client.query('INSERT INTO crescer_student_memberships (id,student_id,class_id,school_year,is_current,created_at,updated_at) VALUES ($1,$2,$3,$4,TRUE,$5,$5)', [membershipId, studentId, classId, schoolYear, now]);
      await createAnnualEnrollment(client, studentId, membershipId, classId, schoolYear, now);
      await recordStudentHistory(client, studentId, membershipId, 'created', user, null, { name, class_id: classId, school_year: schoolYear });
      await client.query('COMMIT');
      return json(res, 201, { ok: true, saved: true, id: studentId, membershipId, classId, schoolYear });
    } catch (error) { await client.query('ROLLBACK'); if (error?.code === '23505') error = Object.assign(new Error('Já existe um aluno com estes dados.'), { status: 409 }); throw error; } finally { client.release(); }
  }
  const match = path.match(/^\/api\/students\/(\d+)$/);
  if (!match) return null;
  const studentId = Number(match[1]);
  if (req.method === 'DELETE') {
    const client = await db.connect(), now = Date.now();
    try {
      await client.query('BEGIN');
      const current = await client.query('SELECT id,name,status,current_class_id FROM crescer_students WHERE id=$1 FOR UPDATE', [studentId]);
      if (!current.rowCount) throw Object.assign(new Error('Aluno não encontrado.'), { status: 404 });
      if (current.rows[0].status === 'inactive') { await client.query('COMMIT'); return json(res, 200, { ok: true, inactivated: true, alreadyInactive: true, id: studentId }); }
      await client.query("UPDATE crescer_students SET status='inactive',updated_by=$1,updated_at=$2 WHERE id=$3", [Number(user.id), now, studentId]);
      await recordStudentHistory(client, studentId, null, 'inactivated', user, current.rows[0], { status: 'inactive', preserved_history: true });
      await client.query('COMMIT');
      return json(res, 200, { ok: true, inactivated: true, id: studentId });
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
  if (req.method !== 'PUT') return null;
  const input = await body(req), membershipId = Number(input.membershipId), classId = Number(input.classId);
  const klass = context.classes.find(item => Number(item.id) === classId && item.status !== 'inactive'), schoolYear = Number(klass?.school_year);
  if (!klass) return json(res, 400, { error: 'Selecione uma turma ativa para concluir o cadastro.' });
  if (!OFFICIAL_SCHOOL_YEARS.includes(schoolYear)) return json(res, 400, { error: 'A turma selecionada precisa estar vinculada a 2026, 2027, 2028 ou 2029.' });
  const before = await db.query('SELECT s.*,m.class_id,m.school_year,m.id AS membership_id FROM crescer_students s JOIN crescer_student_memberships m ON m.student_id=s.id WHERE s.id=$1 AND m.id=$2', [studentId, membershipId]);
  if (!before.rowCount) return json(res, 404, { error: 'Aluno ou vínculo anual não encontrado.' });
  const now = Date.now();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [2026120102]);
    const name = text(input.name,500), motherName = text(input.motherName,500), fatherName = text(input.fatherName,500), guardianPhone = text(input.guardianPhone,120);
    if (!name || !motherName || !fatherName || !guardianPhone) throw Object.assign(new Error('Informe o nome do aluno, o nome do pai, o nome da mãe e o telefone para contato.'), { status: 400 });
    await client.query(`UPDATE crescer_students SET name=$1,guardian_name=$2,guardian_phone=$3,mother_name=$4,father_name=$5,updated_by=$6,updated_at=$7 WHERE id=$8`, [name, motherName || fatherName, guardianPhone, motherName, fatherName, Number(user.id), now, studentId]);
    await client.query('UPDATE crescer_student_memberships SET class_id=$1,school_year=$2,updated_at=$3 WHERE id=$4 AND student_id=$5', [classId, schoolYear, now, membershipId, studentId]);
    const latest = await client.query('SELECT class_id FROM crescer_student_memberships WHERE student_id=$1 ORDER BY school_year DESC LIMIT 1', [studentId]);
    await client.query('UPDATE crescer_students SET current_class_id=$1 WHERE id=$2', [latest.rows[0]?.class_id || classId, studentId]);
    await client.query('UPDATE crescer_student_annual_enrollments SET class_id=$1,school_year=$2,updated_at=$3 WHERE student_id=$4 AND membership_id=$5', [classId, schoolYear, now, studentId, membershipId]);
    const after = { ...input, id: studentId, membership_id: membershipId, class_id: classId, school_year: schoolYear };
    await recordStudentHistory(client, studentId, membershipId, 'updated', user, before.rows[0], after);
    await client.query('COMMIT');
    return json(res, 200, { ok: true, saved: true, id: studentId, membershipId, classId, schoolYear });
  } catch (error) { await client.query('ROLLBACK'); if (error?.code === '23505') error = Object.assign(new Error('Já existe um aluno ou vínculo com estes dados.'), { status: 409 }); throw error; } finally { client.release(); }
}

async function handleAnnualEnrollments(req, res, path) {
  const writeMatch = path.match(/^\/api\/enrollments\/(\d+)$/);
  if ((path === '/api/enrollments' && req.method === 'POST') || (writeMatch && req.method === 'PUT')) {
    await requireUser(req, ENROLLMENT_ROLES);
    const input = await body(req);
    let internalStudentKey = `SYS-ENR-${Date.now()}-${Math.random().toString(36).slice(2,10)}`;
    if (writeMatch) {
      const current = await upstream(req, path, { method: 'GET', copyQuery: false });
      if (current.status === 200 && current.data.enrollment?.registration) internalStudentKey = current.data.enrollment.registration;
    }
    const saved = await upstream(req, path, { method: req.method, copyQuery: false, body: { ...input, registration: internalStudentKey } });
    const cleaned = { ...saved.data };
    if (cleaned.enrollment) { cleaned.enrollment = { ...cleaned.enrollment }; delete cleaned.enrollment.registration; }
    delete cleaned.registration;
    return json(res, saved.status, cleaned);
  }
  if (req.method !== 'GET') return null;
  const user = await requireUser(req, ENROLLMENT_ROLES), db = await ensureSchema(), context = await academicContext(req);
  await syncUpstreamStudents(req, db);
  const match = path.match(/^\/api\/enrollments\/(\d+)$/);
  const baseSql = `SELECT e.*,s.registration,s.name AS student_name,s.birth_date,s.guardian_name,s.guardian_phone,s.enrollment_notes AS notes,m.class_id
    FROM crescer_student_annual_enrollments e JOIN crescer_students s ON s.id=e.student_id JOIN crescer_student_memberships m ON m.id=e.membership_id`;
  if (match && Number(match[1]) >= 1000000000) {
    const result = await db.query(`${baseSql} WHERE e.id=$1`, [Number(match[1])]);
    if (!result.rowCount) return json(res, 404, { error: 'Matrícula anual não encontrada.' });
    const row = result.rows[0], klass = context.classes.find(item => Number(item.id) === Number(row.class_id));
    const enrollment = { ...row, id: Number(row.id), student_id: Number(row.student_id), membership_id: Number(row.membership_id), class_id: Number(row.class_id), code: `MAT-${row.school_year}-${row.student_id}`, grade_id: null, grade_name_snapshot: klass?.grade_level || klass?.name || 'Série vinculada', class_name_snapshot: klass?.name || 'Turma vinculada', enrollment_fee_cents: 0, books_total_cents: 0, uniforms_total_cents: 0, uniform_regular_total_cents: 0, uniform_physical_total_cents: 0, initial_total_cents: 0, monthly_fee_cents: 0, include_first_monthly: 0, created_by_name: 'Gestão Escolar' };
    delete enrollment.registration;
    return json(res, 200, { enrollment, items: [], history: [] });
  }
  if (match) {
    const upstreamDetail = await upstream(req, path, { method: 'GET', copyQuery: false });
    if (upstreamDetail.status === 200 && upstreamDetail.data.enrollment) {
      const enrollment = upstreamDetail.data.enrollment, upstreamId = Number(match[1]);
      const studentKey = String(Number(enrollment.student_id) || enrollment.registration || `matricula-${upstreamId}`);
      await db.query(`INSERT INTO crescer_enrollment_snapshots (upstream_id,student_key,school_year,payload,detail_payload,synced_at) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6)
        ON CONFLICT (upstream_id) DO UPDATE SET student_key=EXCLUDED.student_key,school_year=EXCLUDED.school_year,payload=EXCLUDED.payload,detail_payload=EXCLUDED.detail_payload,synced_at=EXCLUDED.synced_at`, [upstreamId, studentKey, Number(enrollment.school_year) || null, JSON.stringify(enrollment), JSON.stringify(upstreamDetail.data), Date.now()]);
      const cleanDetail = { ...upstreamDetail.data, enrollment: { ...upstreamDetail.data.enrollment } };
      delete cleanDetail.enrollment.registration;
      return json(res, 200, cleanDetail);
    }
    const backup = await db.query('SELECT detail_payload FROM crescer_enrollment_snapshots WHERE upstream_id=$1', [Number(match[1])]);
    if (backup.rows[0]?.detail_payload) { const cleanBackup = { ...backup.rows[0].detail_payload, recovered_from_backup: true, enrollment: { ...backup.rows[0].detail_payload.enrollment } }; delete cleanBackup.enrollment.registration; return json(res, 200, cleanBackup); }
    return json(res, upstreamDetail.status, upstreamDetail.data);
  }
  if (path !== '/api/enrollments') return null;
  const old = await upstream(req, path, { method: 'GET', copyQuery: false });
  if (old.status === 401 || old.status === 403) return json(res, old.status, old.data);
  const upstreamRows = old.status === 200 && Array.isArray(old.data.enrollments) ? old.data.enrollments : [];
  if (upstreamRows.length) {
    const now = Date.now();
    for (const row of upstreamRows) {
      const upstreamId = Number(row.id);
      if (!upstreamId) continue;
      const studentKey = String(Number(row.student_id) || row.registration || `matricula-${upstreamId}`);
      await db.query(`INSERT INTO crescer_enrollment_snapshots (upstream_id,student_key,school_year,payload,synced_at) VALUES ($1,$2,$3,$4::jsonb,$5)
        ON CONFLICT (upstream_id) DO UPDATE SET student_key=EXCLUDED.student_key,school_year=EXCLUDED.school_year,payload=EXCLUDED.payload,synced_at=EXCLUDED.synced_at`, [upstreamId, studentKey, Number(row.school_year) || null, JSON.stringify(row), now]);
    }
  }
  const snapshotResult = await db.query('SELECT payload FROM crescer_enrollment_snapshots ORDER BY school_year DESC,upstream_id DESC');
  const snapshotRows = snapshotResult.rows.map(row => row.payload).filter(Boolean);
  if (old.status >= 400 && old.status !== 404 && !snapshotRows.length) return json(res, old.status, old.data);
  const values = [], where = ["s.status <> 'inactive'"];
  const result = await db.query(`${baseSql} WHERE ${where.join(' AND ')} ORDER BY e.school_year DESC,s.name`, values);
  const local = result.rows.map(row => { const klass = context.classes.find(item => Number(item.id) === Number(row.class_id)); return { ...row, id: Number(row.id), student_id: Number(row.student_id), class_id: Number(row.class_id), code: `MAT-${row.school_year}-${row.student_id}`, grade_name_snapshot: klass?.grade_level || klass?.name || 'Série vinculada', class_name_snapshot: klass?.name || 'Turma vinculada', enrollment_fee_cents: 0, books_total_cents: 0, uniforms_total_cents: 0, uniform_regular_total_cents: 0, uniform_physical_total_cents: 0, initial_total_cents: 0, monthly_fee_cents: 0, include_first_monthly: 0, created_by_name: user.name }; });
  const preservedRows = mergeEnrollmentRecords(upstreamRows, snapshotRows);
  const enrollments = filterEnrollmentRecords(mergeEnrollmentRecords(preservedRows, local), req.query)
    .sort((a, b) => String(b.enrollment_date || '').localeCompare(String(a.enrollment_date || '')) || Number(b.created_at || 0) - Number(a.created_at || 0));
  enrollments.forEach(item => delete item.registration);
  return json(res, 200, { enrollments, recovered_from_backup: snapshotRows.length > 0 && (old.status !== 200 || upstreamRows.length < snapshotRows.length) });
}

async function handleEnrollmentLookup(req, res, path) {
  if (path !== '/api/enrollment-student-lookup' || req.method !== 'GET') return null;
  await requireUser(req, ENROLLMENT_ROLES);
  const result = await upstream(req, path, { method: 'GET' });
  if (result.data.student) { result.data.student = { ...result.data.student }; delete result.data.student.registration; }
  return json(res, result.status, result.data);
}

async function handleSummary(req, res, path) {
  if (path !== '/api/summary' || req.method !== 'GET') return null;
  const user = await requireUser(req, PEDAGOGICAL_ROLES), context = await academicContext(req);
  const result = await upstream(req, path, { method: 'GET', copyQuery: false });
  if (result.status !== 200) return json(res, result.status, result.data);
  const agendas = await allAgendas(req, context, user);
  return json(res, 200, { ...result.data, agendas: agendas.length });
}

async function handleIndicators(req, res, path) {
  if (path !== '/api/indicators' || req.method !== 'GET') return null;
  await requireUser(req, MANAGER_ROLES);
  const result = await upstream(req, path, { method: 'GET' });
  for (const collection of ['students','riskStudents']) if (Array.isArray(result.data[collection])) result.data[collection] = result.data[collection].map(item => { const clean = { ...item }; delete clean.registration; return clean; });
  return json(res, result.status, result.data);
}

async function progressionRules(req) {
  const result = await upstream(req, '/api/progressions', { method: 'GET', copyQuery: false });
  if (result.status === 200 && Array.isArray(result.data.rules)) return result.data.rules;
  return OFFICIAL_GRADES.slice(0, -1).map((grade, index) => ({ id: -(index + 1), from_grade: grade, to_grade: OFFICIAL_GRADES[index + 1], status: 'active' }));
}

function progressionClass(classItem) {
  return {
    id: Number(classItem.id), name: classItem.name, grade_level: classItem.grade_level,
    shift: classItem.shift, school_year: Number(classItem.school_year),
  };
}

async function progressionOverview(req, db, context, rules) {
  const memberships = await db.query(`SELECT s.id,s.name,m.id AS membership_id,m.class_id,m.school_year
    FROM crescer_students s JOIN crescer_student_memberships m ON m.student_id=s.id
    WHERE s.status <> 'inactive' ORDER BY m.school_year,m.class_id,s.name,s.id`);
  const allLinks = new Map();
  for (const row of memberships.rows) allLinks.set(`${row.id}:${row.school_year}`, Number(row.class_id));
  const transitions = [];
  for (const sourceClass of context.classes.filter(item => item.status !== 'inactive')) {
    const sourceYear = Number(sourceClass.school_year), targetYear = sourceYear + 1;
    const students = memberships.rows.filter(row => Number(row.class_id) === Number(sourceClass.id) && Number(row.school_year) === sourceYear);
    if (!students.length || !OFFICIAL_SCHOOL_YEARS.includes(targetYear)) continue;
    const rule = rules.find(item => item.status !== 'inactive' && (gradeKey(item.from_grade) === gradeKey(sourceClass.grade_level) || gradeKey(item.from_grade) === gradeKey(sourceClass.name)));
    if (!rule) continue;
    const destinations = context.classes.filter(item => item.status !== 'inactive' && Number(item.school_year) === targetYear && (gradeKey(item.grade_level) === gradeKey(rule.to_grade) || gradeKey(item.name) === gradeKey(rule.to_grade)));
    const suggested = destinations.find(item => item.shift === sourceClass.shift) || destinations[0] || null;
    const decorated = students.map(student => ({
      id: Number(student.id), name: student.name, membershipId: Number(student.membership_id),
      targetClassId: allLinks.get(`${student.id}:${targetYear}`) || null,
    }));
    transitions.push({
      key: `${sourceClass.id}:${targetYear}`, sourceClassId: Number(sourceClass.id), sourceClassName: sourceClass.name,
      sourceGrade: sourceClass.grade_level || sourceClass.name, sourceYear, targetGrade: rule.to_grade, targetYear,
      suggestedClassId: suggested ? Number(suggested.id) : null, destinations: destinations.map(progressionClass),
      students: decorated, totalStudents: decorated.length,
      pendingStudents: decorated.filter(item => !item.targetClassId).length,
      alreadyProgressed: decorated.filter(item => item.targetClassId).length,
    });
  }
  const candidates = transitions.flatMap(transition => transition.students.filter(student => !student.targetClassId).map(student => ({
    id: student.id, name: student.name, class_id: transition.sourceClassId, class_name: transition.sourceClassName,
    grade_level: transition.sourceGrade, school_year: transition.sourceYear, targetGrade: transition.targetGrade,
    targetYear: transition.targetYear, suggestedClassId: transition.suggestedClassId, destinations: transition.destinations,
  })));
  return { rules, transitions, candidates };
}

async function executeProgressionBatch(req, res, user, db, context, rules) {
  const input = await body(req), sourceClassId = Number(input.sourceClassId), targetClassId = Number(input.targetClassId);
  const sourceYear = Number(input.sourceYear), targetYear = Number(input.targetYear);
  const sourceClass = context.classes.find(item => Number(item.id) === sourceClassId && Number(item.school_year) === sourceYear && item.status !== 'inactive');
  const targetClass = context.classes.find(item => Number(item.id) === targetClassId && Number(item.school_year) === targetYear && item.status !== 'inactive');
  if (!sourceClass || !targetClass) return json(res, 400, { error: 'A turma de origem ou de destino não existe no ano letivo informado.' });
  if (targetYear !== sourceYear + 1) return json(res, 400, { error: 'A turma de destino deve pertencer ao ano letivo imediatamente seguinte.' });
  const rule = rules.find(item => item.status !== 'inactive' && (gradeKey(item.from_grade) === gradeKey(sourceClass.grade_level) || gradeKey(item.from_grade) === gradeKey(sourceClass.name)));
  if (!rule || (gradeKey(targetClass.grade_level) !== gradeKey(rule.to_grade) && gradeKey(targetClass.name) !== gradeKey(rule.to_grade))) return json(res, 400, { error: 'A turma de destino não corresponde à regra de progressão configurada.' });
  const client = await db.connect(), now = Date.now();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [2026113001]);
    const source = await client.query(`SELECT s.id,s.name,m.id AS membership_id FROM crescer_students s
      JOIN crescer_student_memberships m ON m.student_id=s.id
      WHERE s.status <> 'inactive' AND m.class_id=$1 AND m.school_year=$2 ORDER BY s.id FOR UPDATE OF s,m`, [sourceClassId, sourceYear]);
    if (!source.rowCount) throw Object.assign(new Error('Nenhum aluno ativo foi encontrado na turma de origem.'), { status: 409 });
    const sourceIds = source.rows.map(row => Number(row.id));
    const expectedIds = Array.isArray(input.expectedStudentIds) ? [...new Set(input.expectedStudentIds.map(Number).filter(Number.isInteger))].sort((a,b) => a-b) : [];
    if (expectedIds.length && (expectedIds.length !== sourceIds.length || expectedIds.some((id, index) => id !== [...sourceIds].sort((a,b) => a-b)[index]))) throw Object.assign(new Error('A lista da turma mudou desde a conferência. Atualize a página e revise os alunos antes de confirmar.'), { status: 409 });
    const existing = await client.query('SELECT id,student_id,class_id FROM crescer_student_memberships WHERE school_year=$1 AND student_id=ANY($2::bigint[]) FOR UPDATE', [targetYear, sourceIds]);
    const conflicts = existing.rows.filter(row => Number(row.class_id) !== targetClassId);
    if (conflicts.length) throw Object.assign(new Error(`${conflicts.length} aluno(s) já possuem vínculo com outra turma em ${targetYear}. Corrija esses vínculos antes da progressão em lote.`), { status: 409 });
    const byStudent = new Map(existing.rows.map(row => [Number(row.student_id), row]));
    let progressed = 0, alreadyLinked = 0;
    const batch = await client.query(`INSERT INTO crescer_progression_batches (source_class_id,target_class_id,source_school_year,target_school_year,source_grade,target_grade,total_students,progressed_students,already_linked_students,status,actor_user_id,actor_name,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,'processing',$8,$9,$10) RETURNING id`, [sourceClassId,targetClassId,sourceYear,targetYear,sourceClass.grade_level || sourceClass.name,targetClass.grade_level || targetClass.name,source.rowCount,Number(user.id),user.name,now]);
    const batchId = Number(batch.rows[0].id);
    for (const student of source.rows) {
      const studentId = Number(student.id); let targetMembership = byStudent.get(studentId);
      if (!targetMembership) {
        const membershipId = await nextLocalId(client, 'crescer_student_memberships');
        const inserted = await client.query(`INSERT INTO crescer_student_memberships (id,student_id,class_id,school_year,is_current,created_at,updated_at)
          VALUES ($1,$2,$3,$4,FALSE,$5,$5) RETURNING id,student_id,class_id`, [membershipId,studentId,targetClassId,targetYear,now]);
        targetMembership = inserted.rows[0]; progressed++;
        await recordStudentHistory(client, studentId, membershipId, 'progressed', user,
          { class_id: sourceClassId, school_year: sourceYear },
          { class_id: targetClassId, school_year: targetYear, batch_id: batchId });
      } else alreadyLinked++;
      await createAnnualEnrollment(client, studentId, Number(targetMembership.id), targetClassId, targetYear, now);
      const latest = await client.query('SELECT MAX(school_year)::int AS year FROM crescer_student_memberships WHERE student_id=$1', [studentId]);
      if (Number(latest.rows[0]?.year) <= targetYear) {
        await client.query('UPDATE crescer_student_memberships SET is_current=(id=$1),updated_at=CASE WHEN id=$1 THEN $2 ELSE updated_at END WHERE student_id=$3', [Number(targetMembership.id),now,studentId]);
        await client.query('UPDATE crescer_students SET current_class_id=$1,updated_by=$2,updated_at=$3 WHERE id=$4', [targetClassId,Number(user.id),now,studentId]);
      }
      await client.query('INSERT INTO crescer_progression_batch_items (batch_id,student_id,source_membership_id,target_membership_id,created_at) VALUES ($1,$2,$3,$4,$5)', [batchId,studentId,Number(student.membership_id),Number(targetMembership.id),now]);
    }
    const verified = await client.query('SELECT COUNT(DISTINCT student_id)::int AS total FROM crescer_student_memberships WHERE school_year=$1 AND class_id=$2 AND student_id=ANY($3::bigint[])', [targetYear,targetClassId,sourceIds]);
    if (Number(verified.rows[0]?.total) !== source.rowCount) throw new Error('A verificação final não confirmou todos os alunos na turma de destino.');
    await client.query("UPDATE crescer_progression_batches SET progressed_students=$1,already_linked_students=$2,status='completed' WHERE id=$3", [progressed,alreadyLinked,batchId]);
    await client.query('COMMIT');
    return json(res, 200, { ok: true, batchId, totalStudents: source.rowCount, progressedStudents: progressed, alreadyLinkedStudents: alreadyLinked, sourceClassId, targetClassId, sourceYear, targetYear });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

async function handleProgressions(req, res, path) {
  if (path !== '/api/progressions' && path !== '/api/progressions/batch') return null;
  const user = await requireUser(req, MANAGER_ROLES), db = await ensureSchema(), context = await academicContext(req);
  await syncUpstreamStudents(req, db);
  const rules = await progressionRules(req);
  if (path === '/api/progressions' && req.method === 'GET') return json(res, 200, withoutStudentRegistration(await progressionOverview(req, db, context, rules)));
  if (path === '/api/progressions/batch' && req.method === 'POST') return executeProgressionBatch(req, res, user, db, context, rules);
  return null;
}

function bookResponse(row) {
  return { ...row, id: Number(row.id), quantity: row.quantity === null ? null : Number(row.quantity) };
}

async function handleLibrary(req, res, path) {
  const user = await requireUser(req);
  const db = await ensureSchema();
  const match = path.match(/^\/api\/library-books\/(\d+)$/);
  if (path === '/api/library-books' && req.method === 'GET') {
    const search = String(req.query.search || '').trim();
    const result = search ? await db.query('SELECT * FROM crescer_library_books WHERE title ILIKE $1 OR COALESCE(author,\'\') ILIKE $1 ORDER BY title LIMIT 500', [`%${search}%`]) : await db.query('SELECT * FROM crescer_library_books ORDER BY title LIMIT 500');
    return json(res, 200, { books: result.rows.map(bookResponse) });
  }
  if (match && req.method === 'GET') {
    const result = await db.query('SELECT * FROM crescer_library_books WHERE id=$1', [Number(match[1])]);
    return result.rowCount ? json(res, 200, { book: bookResponse(result.rows[0]) }) : json(res, 404, { error: 'Livro não encontrado.' });
  }
  if (!MANAGER_ROLES.has(user.role)) return json(res, 403, { error: 'Somente Administração e Gestão Escolar podem alterar a Biblioteca.' });
  if (match && req.method === 'DELETE') {
    await db.query('DELETE FROM crescer_library_books WHERE id=$1', [Number(match[1])]);
    return json(res, 200, { ok: true });
  }
  if (!((path === '/api/library-books' && req.method === 'POST') || (match && req.method === 'PUT'))) return null;
  const input = await body(req);
  const title = text(input.title, 500);
  const author = text(input.author, 500);
  if (!title) return json(res, 400, { error: 'Informe o nome do livro.' });
  const quantity = input.quantity === '' || input.quantity === null || input.quantity === undefined ? null : Math.max(0, Number.parseInt(input.quantity, 10));
  if (quantity !== null && !Number.isFinite(quantity)) return json(res, 400, { error: 'Informe uma quantidade válida.' });
  const now = Date.now();
  try {
    if (match) {
      const id = Number(match[1]);
      const result = await db.query(`UPDATE crescer_library_books SET title=$1,title_key=$2,author=$3,author_key=$4,synopsis=$5,publisher=$6,age_range=$7,quantity=$8,updated_by=$9,updated_by_name=$10,updated_at=$11 WHERE id=$12 RETURNING *`, [title, key(title), author, key(author), text(input.synopsis), text(input.publisher, 240), text(input.ageRange, 120), quantity, Number(user.id), user.name, now, id]);
      return result.rowCount ? json(res, 200, { ok: true, id, book: bookResponse(result.rows[0]) }) : json(res, 404, { error: 'Livro não encontrado.' });
    }
    const code = `BIB-${new Date().getFullYear()}-${String(Date.now()).slice(-8)}`;
    const result = await db.query(`INSERT INTO crescer_library_books (accession_code,title,title_key,author,author_key,synopsis,publisher,age_range,quantity,created_by,created_by_name,updated_by,updated_by_name,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$10,$11,$12,$12) RETURNING *`, [code, title, key(title), author, key(author), text(input.synopsis), text(input.publisher, 240), text(input.ageRange, 120), quantity, Number(user.id), user.name, now]);
    return json(res, 201, { ok: true, id: Number(result.rows[0].id), accessionCode: code, book: bookResponse(result.rows[0]) });
  } catch (error) {
    if (error?.code === '23505') return json(res, 409, { error: 'Este livro e autor já estão cadastrados.' });
    throw error;
  }
}

export default async function handler(req, res) {
  const path = requestPath(req);
  try {
    if (path === '/api/session') {
      const response = await handleTeacherSession(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/summary') {
      const response = await handleSummary(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/indicators') {
      const response = await handleIndicators(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/progressions' || path === '/api/progressions/batch') {
      const response = await handleProgressions(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/classes' || path === '/api/academic-config') {
      const response = await handleAcademicCatalog(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/library-books' || /^\/api\/library-books\/\d+$/.test(path)) {
      const response = await handleLibrary(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/agendas' || path === '/api/agenda-status' || path === '/api/agenda-history' || /^\/api\/agendas\/-?\d+(?:\/history)?$/.test(path)) {
      const response = await handleAgendas(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/report-agendas') {
      const response = await handleAgendaReports(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/attendance') {
      const response = await handleAttendance(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/users' || /^\/api\/users\/\d+\/assignments$/.test(path) || /^\/api\/teacher-assignments\/\d+$/.test(path)) {
      const response = await handleTeacherAssignments(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/school-years' || path === '/api/students' || /^\/api\/students\/\d+(?:\/history)?$/.test(path)) {
      const response = await handleStudents(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/enrollments' || /^\/api\/enrollments\/\d+$/.test(path)) {
      const response = await handleAnnualEnrollments(req, res, path);
      if (response !== null) return response;
    }
    if (path === '/api/enrollment-student-lookup') {
      const response = await handleEnrollmentLookup(req, res, path);
      if (response !== null) return response;
    }
    if (MANAGER_ONLY_ROUTES.some(pattern => pattern.test(path))) await requireUser(req, MANAGER_ROLES);
    return proxy(req, res, path);
  } catch (error) {
    console.error(error);
    return json(res, error.status || 500, { error: error.status ? error.message : 'Erro interno ao acessar o banco de dados.' });
  }
}
