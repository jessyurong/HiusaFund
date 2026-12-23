import type { Queryable } from './db';
import type { SettingsRow } from './ledger';
import { badRequest } from './errors';
import { optionalString } from './validate';
import {
  ATTENDANCE_STATUSES,
  DEFAULT_ATTENDANCE_RULES,
  evaluateAttendanceForMember,
  type AttendanceMeetingRef,
  type AttendanceRecordRef,
} from '../_shared/attendance';
import type {
  AttendanceRules,
  AttendanceStatus,
  AttendanceSummary,
  Meeting,
  MeetingAttendanceRecord,
  MemberAttendanceHistoryItem,
} from '../_shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface MeetingRow {
  id: string;
  meeting_date: string;
  title: string;
  notes: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface AttendanceRecordRow {
  id: string;
  meeting_id: string;
  member_id: string;
  status: AttendanceStatus;
  note: string | null;
  member_no: string;
  member_name: string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

export function rulesFromSettingsRow(row: SettingsRow | null | undefined): AttendanceRules {
  if (!row) return { ...DEFAULT_ATTENDANCE_RULES };
  return {
    requiredCount: Number(row.attendance_required_count),
    windowSize: Number(row.attendance_window_size),
    lateCounts: Boolean(row.count_late_as_present),
    excusedCounts: Boolean(row.count_excused_as_present),
  };
}

async function windowMeetings(
  db: Queryable,
  asOfDate: string,
  windowSize: number,
): Promise<AttendanceMeetingRef[]> {
  const { rows } = await db.query<{ id: string; meeting_date: string }>(
    `SELECT id, meeting_date
       FROM meetings
      WHERE meeting_date <= $1
      ORDER BY meeting_date DESC, id DESC
      LIMIT $2`,
    [asOfDate, windowSize],
  );
  return rows.map((row) => ({ id: row.id, meetingDate: row.meeting_date }));
}

export async function getMemberAttendanceSummary(
  db: Queryable,
  memberId: string,
  asOfDate: string,
  settingsRow: SettingsRow | null,
): Promise<AttendanceSummary> {
  const summaries = await getMemberAttendanceSummaries(db, [memberId], asOfDate, settingsRow);
  return summaries.get(memberId) ?? evaluateAttendanceForMember({
    meetings: [],
    records: [],
    memberId,
    rules: rulesFromSettingsRow(settingsRow),
    asOfDate,
  });
}

/** Batch summaries for member lists (one query for the meeting window + one for records). */
export async function getMemberAttendanceSummaries(
  db: Queryable,
  memberIds: readonly string[],
  asOfDate: string,
  settingsRow: SettingsRow | null,
): Promise<Map<string, AttendanceSummary>> {
  const rules = rulesFromSettingsRow(settingsRow);
  const summaries = new Map<string, AttendanceSummary>();
  if (memberIds.length === 0) return summaries;

  const meetings = await windowMeetings(db, asOfDate, rules.windowSize);
  const recordsByMember = new Map<string, AttendanceRecordRef[]>();

  if (meetings.length > 0) {
    const result = await db.query<{ meeting_id: string; member_id: string; status: AttendanceStatus }>(
      `SELECT meeting_id, member_id, status
         FROM attendance_records
        WHERE meeting_id = ANY($1::uuid[]) AND member_id = ANY($2::uuid[])`,
      [meetings.map((m) => m.id), memberIds],
    );
    for (const row of result.rows) {
      const list = recordsByMember.get(row.member_id) ?? [];
      list.push({ meetingId: row.meeting_id, memberId: row.member_id, status: row.status });
      recordsByMember.set(row.member_id, list);
    }
  }

  for (const memberId of memberIds) {
    summaries.set(
      memberId,
      evaluateAttendanceForMember({
        meetings,
        records: recordsByMember.get(memberId) ?? [],
        memberId,
        rules,
        asOfDate,
      }),
    );
  }

  const newMemberRequiredMeetings = settingsRow
    ? Number(settingsRow.new_member_required_meetings)
    : 0;
  if (newMemberRequiredMeetings > 0) {
    const metaRes = await db.query<{ id: string; joined_on: string; has_loan: boolean }>(
      `SELECT m.id, m.joined_on,
              EXISTS (
                SELECT 1 FROM loans l
                 WHERE l.member_id = m.id AND l.status NOT IN ('rejected', 'voided')
              ) AS has_loan
         FROM members m
        WHERE m.id = ANY($1::uuid[])`,
      [memberIds],
    );
    const newMembers = metaRes.rows.filter((row) => !row.has_loan);
    if (newMembers.length > 0) {
      const lifetimeMeetings = await db.query<{ id: string; meeting_date: string }>(
        `SELECT id, meeting_date
           FROM meetings
          WHERE meeting_date <= $1
          ORDER BY meeting_date ASC, id ASC`,
        [asOfDate],
      );
      const lifetimeRecords =
        lifetimeMeetings.rows.length > 0
          ? await db.query<{ meeting_id: string; member_id: string; status: AttendanceStatus }>(
              `SELECT meeting_id, member_id, status
                 FROM attendance_records
                WHERE meeting_id = ANY($1::uuid[]) AND member_id = ANY($2::uuid[])`,
              [lifetimeMeetings.rows.map((m) => m.id), newMembers.map((m) => m.id)],
            )
          : { rows: [] };

      const statusByMemberMeeting = new Map<string, AttendanceStatus>();
      for (const row of lifetimeRecords.rows) {
        statusByMemberMeeting.set(`${row.member_id}:${row.meeting_id}`, row.status);
      }

      for (const meta of newMembers) {
        let qualifyingCount = 0;
        let meetingsConsidered = 0;
        for (const meeting of lifetimeMeetings.rows) {
          meetingsConsidered += 1;
          const status = statusByMemberMeeting.get(`${meta.id}:${meeting.id}`);
          if (status === 'present') qualifyingCount += 1;
          else if (status === 'late' && rules.lateCounts) qualifyingCount += 1;
          else if (status === 'excused' && rules.excusedCounts) qualifyingCount += 1;
        }
        const requirement = {
          requiredCount: newMemberRequiredMeetings,
          qualifyingCount,
          meetingsConsidered,
          eligible: qualifyingCount >= newMemberRequiredMeetings,
        };
        const base = summaries.get(meta.id);
        if (!base) continue;
        summaries.set(meta.id, {
          ...base,
          eligible: requirement.eligible,
          newMemberRequirement: requirement,
        });
      }
    }
  }

  return summaries;
}

export async function getMemberAttendanceHistory(
  db: Queryable,
  memberId: string,
  asOfDate: string,
  settingsRow: SettingsRow | null,
): Promise<MemberAttendanceHistoryItem[]> {
  const rules = rulesFromSettingsRow(settingsRow);
  const meetings = await windowMeetings(db, asOfDate, rules.windowSize);
  if (meetings.length === 0) return [];

  const { rows } = await db.query<{ meeting_id: string; status: AttendanceStatus }>(
    `SELECT meeting_id, status
       FROM attendance_records
      WHERE member_id = $1 AND meeting_id = ANY($2::uuid[])`,
    [memberId, meetings.map((m) => m.id)],
  );
  const statusByMeeting = new Map(rows.map((row) => [row.meeting_id, row.status]));

  const { rows: meetingRows } = await db.query<{ id: string; meeting_date: string; title: string }>(
    `SELECT id, meeting_date, title
       FROM meetings
      WHERE id = ANY($1::uuid[])`,
    [meetings.map((m) => m.id)],
  );
  const meetingById = new Map(meetingRows.map((row) => [row.id, row]));

  return meetings.map((meeting) => {
    const row = meetingById.get(meeting.id);
    return {
      meetingId: meeting.id,
      meetingDate: row?.meeting_date ?? meeting.meetingDate,
      title: row?.title ?? 'Meeting',
      status: statusByMeeting.get(meeting.id) ?? null,
    };
  });
}

function countsFromRecords(records: MeetingAttendanceRecord[]): {
  presentCount: number;
  lateCount: number;
  absentCount: number;
  excusedCount: number;
} {
  let presentCount = 0;
  let lateCount = 0;
  let absentCount = 0;
  let excusedCount = 0;
  for (const record of records) {
    if (record.status === 'present') presentCount += 1;
    else if (record.status === 'late') lateCount += 1;
    else if (record.status === 'excused') excusedCount += 1;
    else absentCount += 1;
  }
  return { presentCount, lateCount, absentCount, excusedCount };
}

function mapMeeting(row: MeetingRow, records: MeetingAttendanceRecord[]): Meeting {
  return {
    id: row.id,
    meetingDate: row.meeting_date,
    title: row.title,
    notes: row.notes,
    records,
    ...countsFromRecords(records),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

async function loadRecordsForMeetings(
  db: Queryable,
  meetingIds: readonly string[],
): Promise<Map<string, MeetingAttendanceRecord[]>> {
  const byMeeting = new Map<string, MeetingAttendanceRecord[]>();
  if (meetingIds.length === 0) return byMeeting;
  const { rows } = await db.query<AttendanceRecordRow>(
    `SELECT ar.id, ar.meeting_id, ar.member_id, ar.status, ar.note,
            m.member_no, m.full_name AS member_name
       FROM attendance_records ar
       JOIN members m ON m.id = ar.member_id
      WHERE ar.meeting_id = ANY($1::uuid[])
      ORDER BY m.member_no ASC`,
    [meetingIds],
  );
  for (const row of rows) {
    const list = byMeeting.get(row.meeting_id) ?? [];
    list.push({
      id: row.id,
      memberId: row.member_id,
      memberNo: row.member_no,
      memberName: row.member_name,
      status: row.status,
      note: row.note,
    });
    byMeeting.set(row.meeting_id, list);
  }
  return byMeeting;
}

export async function listMeetings(
  db: Queryable,
  asOfDate: string,
  limit: number,
): Promise<Meeting[]> {
  const { rows } = await db.query<MeetingRow>(
    `SELECT * FROM meetings
      WHERE meeting_date <= $1
      ORDER BY meeting_date DESC, id DESC
      LIMIT $2`,
    [asOfDate, limit],
  );
  const recordsByMeeting = await loadRecordsForMeetings(db, rows.map((r) => r.id));
  return rows.map((row) => mapMeeting(row, recordsByMeeting.get(row.id) ?? []));
}

export async function getMeetingById(db: Queryable, id: string): Promise<Meeting | null> {
  const { rows } = await db.query<MeetingRow>('SELECT * FROM meetings WHERE id = $1', [id]);
  if (!rows.length) return null;
  const recordsByMeeting = await loadRecordsForMeetings(db, [id]);
  return mapMeeting(rows[0], recordsByMeeting.get(id) ?? []);
}

export function meetingSnapshot(meeting: Meeting): Record<string, unknown> {
  return {
    meetingDate: meeting.meetingDate,
    title: meeting.title,
    notes: meeting.notes,
    records: meeting.records.map((record) => ({
      memberId: record.memberId,
      memberNo: record.memberNo,
      status: record.status,
      note: record.note,
    })),
  };
}

export interface AttendanceRecordInput {
  memberId: string;
  status: AttendanceStatus | null;
  note: string | null;
}

/** Validate a submitted attendance list. Null statuses are accepted only for edits (clear a row). */
export function parseAttendanceRecords(raw: unknown, allowNull: boolean): AttendanceRecordInput[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw badRequest('Attendance records must be a list.');
  if (raw.length > 1000) throw badRequest('Too many attendance records.');

  const seen = new Set<string>();
  const parsed: AttendanceRecordInput[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw badRequest('Each attendance record must be an object.');
    }
    const record = item as Record<string, unknown>;
    const memberId = typeof record.memberId === 'string' ? record.memberId.trim() : '';
    if (!UUID_RE.test(memberId)) throw badRequest('Attendance record has an invalid member.');
    if (seen.has(memberId)) throw badRequest('Each member may only appear once per meeting.');
    seen.add(memberId);

    if (record.status === null) {
      if (!allowNull) throw badRequest('Attendance status is required.');
      parsed.push({ memberId, status: null, note: null });
      continue;
    }
    if (
      typeof record.status !== 'string' ||
      !(ATTENDANCE_STATUSES as readonly string[]).includes(record.status)
    ) {
      throw badRequest(
        `Attendance status must be one of: ${ATTENDANCE_STATUSES.join(', ')}.`,
      );
    }
    parsed.push({
      memberId,
      status: record.status as AttendanceStatus,
      note: optionalString(record.note, 'Attendance note', 300),
    });
  }
  return parsed;
}

/** Confirm all referenced members exist; throws a clean 400 otherwise. */
export async function assertMembersExist(
  db: Queryable,
  memberIds: readonly string[],
): Promise<void> {
  if (memberIds.length === 0) return;
  const { rows } = await db.query<{ id: string }>(
    'SELECT id FROM members WHERE id = ANY($1::uuid[])',
    [memberIds],
  );
  if (rows.length !== memberIds.length) {
    throw badRequest('One or more attendance members were not found.');
  }
}
