"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { saveAttendanceAction, syncOfflineAttendanceAction } from "@/app/(protected)/attendance/actions";
import {
  enqueueOfflineMutation,
  listOfflineMutations,
  removeOfflineMutation,
  updateOfflineMutation,
} from "@/lib/offline/queue";

type AttendanceStatus = "present" | "absent" | "late" | "excused" | "sick";
type StudentRow = {
  id: string;
  admission_number: string | null;
  first_name: string;
  middle_name: string | null;
  last_name: string;
};
type InitialRecord = { student_id: string; status: AttendanceStatus; remark: string | null };
type SavedPayload = { classId: string; attendanceDate: string; notes: string; records: unknown };

const OPTIONS: { value: AttendanceStatus; label: string; short: string }[] = [
  { value: "present", label: "Present", short: "P" },
  { value: "absent", label: "Absent", short: "A" },
  { value: "late", label: "Late", short: "L" },
  { value: "excused", label: "Excused", short: "E" },
  { value: "sick", label: "Sick", short: "S" },
];

export function AttendanceRegister({
  classId, attendanceDate, students, initialRecords, initialNotes, locked, userId, schoolId,
}: {
  classId: string;
  attendanceDate: string;
  students: StudentRow[];
  initialRecords: InitialRecord[];
  initialNotes: string;
  locked: boolean;
  userId: string;
  schoolId: string;
}) {
  const initialMap = new Map(initialRecords.map((r) => [r.student_id, r]));
  const [statuses, setStatuses] = useState<Record<string, AttendanceStatus>>(
    Object.fromEntries(students.map((s) => [s.id, initialMap.get(s.id)?.status || "present"])),
  );
  const [remarks, setRemarks] = useState<Record<string, string>>(
    Object.fromEntries(students.map((s) => [s.id, initialMap.get(s.id)?.remark || ""])),
  );
  const [notes, setNotes] = useState(initialNotes);
  const [offlineMessage, setOfflineMessage] = useState("");
  const [pending, setPending] = useState(0);
  const [savingOffline, setSavingOffline] = useState(false);
  const [isOnline, setIsOnline] = useState(true);

  const records = students.map((student) => ({
    student_id: student.id,
    status: statuses[student.id] || "present",
    remark: remarks[student.id] || "",
  }));
  const payload: SavedPayload = { classId, attendanceDate, notes, records };

  const counts = useMemo(() => {
    const out: Record<AttendanceStatus, number> = { present: 0, absent: 0, late: 0, excused: 0, sick: 0 };
    Object.values(statuses).forEach((status) => { out[status] += 1; });
    return out;
  }, [statuses]);

  async function refreshPending() {
    try {
      const rows = await listOfflineMutations(userId, schoolId);
      setPending(rows.filter((row) => row.kind === "attendance").length);
    } catch {
      // Browsers without IndexedDB will show an error when an offline save is attempted.
    }
  }

  async function syncQueuedAttendance() {
    if (!navigator.onLine) return;
    try {
      const rows = await listOfflineMutations(userId, schoolId);
      for (const row of rows.filter((item) => item.kind === "attendance")) {
        const saved = row.payload as unknown as SavedPayload;
        if (!saved?.classId || !saved?.attendanceDate || !Array.isArray(saved.records)) continue;
        await updateOfflineMutation(row.id, userId, schoolId, { status: "syncing", attempts: row.attempts + 1, lastError: undefined });
        const result = await syncOfflineAttendanceAction(saved);
        if (result.ok) {
          await removeOfflineMutation(row.id, userId, schoolId);
        } else {
          await updateOfflineMutation(row.id, userId, schoolId, { status: "failed", lastError: result.error || "Sync failed." });
          setOfflineMessage("Your attendance is still saved on this device. Sync needs attention: " + (result.error || "Unknown error"));
        }
      }
      await refreshPending();
    } catch (error) {
      setOfflineMessage("Attendance remains on this device. Sign in and reconnect to sync. " + (error instanceof Error ? error.message : ""));
      await refreshPending();
    }
  }

  useEffect(() => {
    let active = true;
    async function restoreAndSync() {
      try {
        const rows = await listOfflineMutations(userId, schoolId);
        if (!active) return;
        const draft = rows.find((row) => row.kind === "attendance" &&
          (row.payload as unknown as SavedPayload).classId === classId &&
          (row.payload as unknown as SavedPayload).attendanceDate === attendanceDate);
        if (draft) {
          const saved = draft.payload as unknown as SavedPayload;
          const savedRecords = Array.isArray(saved.records) ? saved.records as InitialRecord[] : [];
          setStatuses(Object.fromEntries(savedRecords.map((r) => [r.student_id, r.status])));
          setRemarks(Object.fromEntries(savedRecords.map((r) => [r.student_id, r.remark || ""])));
          setNotes(saved.notes || "");
          setOfflineMessage("Recovered unsynchronised attendance saved on this device.");
        }
        setPending(rows.filter((row) => row.kind === "attendance").length);
      } catch {
        // IndexedDB may be unavailable; online attendance remains usable.
      }
      if (navigator.onLine) await syncQueuedAttendance();
    }
    const onOnline = () => { setIsOnline(true); void syncQueuedAttendance(); };
    const onOffline = () => setIsOnline(false);
    setIsOnline(navigator.onLine);
    void restoreAndSync();
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { active = false; window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
  }, [classId, attendanceDate, userId, schoolId]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (navigator.onLine) return; // Keep the existing authenticated server-action path online.
    event.preventDefault();
    if (locked || savingOffline) return;
    setSavingOffline(true);
    try {
      const existing = await listOfflineMutations(userId, schoolId);
      const previous = existing.find((row) => row.kind === "attendance" &&
        (row.payload as unknown as SavedPayload).classId === classId &&
        (row.payload as unknown as SavedPayload).attendanceDate === attendanceDate);
      if (previous) {
        await updateOfflineMutation(previous.id, userId, schoolId, { status: "pending", lastError: undefined });
        // Replace the old snapshot by deleting it and adding the latest complete register.
        await removeOfflineMutation(previous.id, userId, schoolId);
      }
      await enqueueOfflineMutation({
        kind: "attendance", userId, schoolId, payload: payload as unknown as Record<string, unknown>,
      });
      setOfflineMessage("Attendance saved on this device. It will sync automatically when internet returns.");
      await refreshPending();
    } catch (error) {
      setOfflineMessage("Could not save offline. Keep this page open and check that this browser allows local site storage. " +
        (error instanceof Error ? error.message : ""));
    } finally {
      setSavingOffline(false);
    }
  }

  function markAll(status: AttendanceStatus) {
    if (locked) return;
    setStatuses(Object.fromEntries(students.map((student) => [student.id, status])));
  }

  return (
    <form action={saveAttendanceAction} onSubmit={handleSubmit}>
      <input type="hidden" name="class_id" value={classId} />
      <input type="hidden" name="attendance_date" value={attendanceDate} />
      <input type="hidden" name="records_json" value={JSON.stringify(records)} />
      <div className="attendance-toolbar">
        <div className="attendance-counts">
          <span><b>{counts.present}</b> Present</span><span><b>{counts.absent}</b> Absent</span>
          <span><b>{counts.late}</b> Late</span><span><b>{counts.excused}</b> Excused</span><span><b>{counts.sick}</b> Sick</span>
        </div>
        <div className="action-row">
          <button className="button secondary compact" type="button" onClick={() => markAll("present")} disabled={locked}>Mark all present</button>
          <button className="button secondary compact" type="button" onClick={() => markAll("absent")} disabled={locked}>Mark all absent</button>
        </div>
      </div>
      {offlineMessage ? <div className="notice">{offlineMessage}</div> : null}
      {pending > 0 ? <div className="notice">{pending} attendance submission(s) awaiting synchronisation for this account.</div> : null}
      <div className="attendance-list">
        {students.map((student, index) => {
          const fullName = [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" ");
          const current = statuses[student.id] || "present";
          return (
            <article className="attendance-row" key={student.id}>
              <div className="attendance-student">
                <span className="attendance-number">{index + 1}</span>
                <div><strong>{fullName}</strong><small>{student.admission_number || "No admission number"}</small></div>
              </div>
              <div className="attendance-status-buttons">
                {OPTIONS.map((option) => (
                  <button key={option.value} type="button" title={option.label}
                    className={`attendance-status ${option.value} ${current === option.value ? "selected" : ""}`}
                    onClick={() => !locked && setStatuses((prev) => ({ ...prev, [student.id]: option.value }))}
                    disabled={locked}>
                    <span>{option.short}</span><small>{option.label}</small>
                  </button>
                ))}
              </div>
              <div className="attendance-remark">
                <input value={remarks[student.id] || ""} onChange={(event) =>
                  setRemarks((prev) => ({ ...prev, [student.id]: event.target.value }))}
                  placeholder="Optional remark" disabled={locked} />
              </div>
            </article>
          );
        })}
      </div>
      <div className="attendance-notes">
        <div className="field">
          <label>Register notes</label>
          <textarea name="notes" rows={2} value={notes} onChange={(event) => setNotes(event.target.value)}
            placeholder="Optional class-level note for this date" disabled={locked} />
        </div>
        {!locked ? <button className="button" type="submit" disabled={savingOffline}>
          {savingOffline ? "Saving on this device…" : isOnline ? "Save attendance" : "Save attendance offline"}
        </button> : <div className="notice">This register is locked. Admin or Supervisor must unlock it before changes can be saved.</div>}
      </div>
    </form>
  );
}
