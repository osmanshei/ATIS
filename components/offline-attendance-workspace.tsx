"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  enqueueOfflineOperation,
  getActiveOfflineLease,
  listOfflineOperations,
  readScopedOfflineData,
  replaceOfflineOperationPayload,
  saveScopedOfflineData,
  type OfflineAccessLease,
} from "@/lib/offline/store";
import { syncOfflineQueue } from "@/lib/offline/sync";

type AttendanceStatus = "present" | "absent" | "late" | "excused" | "sick";

type StudentRow = {
  id: string;
  admission_number: string | null;
  first_name: string;
  middle_name: string | null;
  last_name: string;
};

type InitialRecord = {
  student_id: string;
  status: AttendanceStatus;
  remark: string | null;
};

type CachedRegister = {
  classId: string;
  attendanceDate: string;
  className: string;
  students: StudentRow[];
  initialRecords: InitialRecord[];
  initialNotes: string;
  expectedUpdatedAt: string | null;
  locked: boolean;
  cachedAt: string;
  pendingOperationId?: string;
};

const OPTIONS: { value: AttendanceStatus; label: string; short: string }[] = [
  { value: "present", label: "Present", short: "P" },
  { value: "absent", label: "Absent", short: "A" },
  { value: "late", label: "Late", short: "L" },
  { value: "excused", label: "Excused", short: "E" },
  { value: "sick", label: "Sick", short: "S" },
];

export function OfflineAttendanceWorkspace() {
  const [lease, setLease] = useState<OfflineAccessLease | null>(null);
  const [register, setRegister] = useState<CachedRegister | null>(null);
  const [statuses, setStatuses] = useState<Record<string, AttendanceStatus>>({});
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [online, setOnline] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;

    async function loadRegister() {
      try {
        const currentLease = await getActiveOfflineLease();
        if (!currentLease) {
          throw new Error("Offline access has expired or has not been prepared. Reconnect to ATIS and open the class register while online.");
        }

        const params = new URLSearchParams(window.location.search);
        const classId = params.get("class") || "";
        const attendanceDate = params.get("date") || "";

        if (!classId || !/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate)) {
          throw new Error("The class or attendance date is missing. Open this workspace from a prepared class register.");
        }

        const cacheKey = "attendance:" + classId + ":" + attendanceDate;
        const cached = await readScopedOfflineData<CachedRegister>(
          currentLease.userId,
          currentLease.schoolId,
          cacheKey,
        );

        if (!cached || cached.classId !== classId || cached.attendanceDate !== attendanceDate) {
          throw new Error("This class register has not been prepared on this device. Reconnect and open the normal attendance register first.");
        }

        if (!active) return;

        setLease(currentLease);
        setRegister(cached);
        setNotes(cached.initialNotes || "");

        const recordMap = new Map(cached.initialRecords.map((record) => [record.student_id, record]));
        setStatuses(
          Object.fromEntries(
            cached.students.map((student) => [
              student.id,
              recordMap.get(student.id)?.status || "present",
            ]),
          ),
        );
        setRemarks(
          Object.fromEntries(
            cached.students.map((student) => [
              student.id,
              recordMap.get(student.id)?.remark || "",
            ]),
          ),
        );
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : "The offline register could not be opened.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    const updateNetwork = () => setOnline(navigator.onLine);
    updateNetwork();
    window.addEventListener("online", updateNetwork);
    window.addEventListener("offline", updateNetwork);
    void loadRegister();

    return () => {
      active = false;
      window.removeEventListener("online", updateNetwork);
      window.removeEventListener("offline", updateNetwork);
    };
  }, []);

  useEffect(() => {
    if (!lease) return;
    const handleOnline = () => {
      void syncOfflineQueue(lease.userId, lease.schoolId)
        .then(async (result) => {
          if (register) {
            const cacheKey = "attendance:" + register.classId + ":" + register.attendanceDate;
            const refreshed = await readScopedOfflineData<CachedRegister>(
              lease.userId,
              lease.schoolId,
              cacheKey,
            );
            if (refreshed) setRegister(refreshed);
          }
          if (result.conflicts > 0) {
            setNotice(result.conflicts + " register(s) need review.");
          } else if (result.synced > 0) {
            setNotice(result.synced + " offline register(s) synchronised.");
          }
        })
        .catch(() => setNotice("The saved register is waiting for a stable connection."));
    };
    if (navigator.onLine) handleOnline();
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [lease, register?.classId, register?.attendanceDate]);

  const counts = useMemo(() => {
    const out: Record<AttendanceStatus, number> = {
      present: 0,
      absent: 0,
      late: 0,
      excused: 0,
      sick: 0,
    };
    Object.values(statuses).forEach((status) => {
      out[status] += 1;
    });
    return out;
  }, [statuses]);

  function markAll(status: AttendanceStatus) {
    if (!register || register.locked) return;
    setStatuses(Object.fromEntries(register.students.map((student) => [student.id, status])));
  }

  async function syncNow() {
    if (!lease || !navigator.onLine) return;
    try {
      const result = await syncOfflineQueue(lease.userId, lease.schoolId);
      if (register) {
        const cacheKey = "attendance:" + register.classId + ":" + register.attendanceDate;
        const refreshed = await readScopedOfflineData<CachedRegister>(
          lease.userId,
          lease.schoolId,
          cacheKey,
        );
        if (refreshed) setRegister(refreshed);
      }
      if (result.conflicts > 0) {
        setNotice(result.conflicts + " register(s) need review. The original entries remain saved on this device.");
      } else if (result.synced > 0) {
        setNotice(result.synced + " register(s) synchronised successfully.");
      } else if (result.pending > 0) {
        setNotice("Some entries are still waiting for a stable connection or a fresh sign-in.");
      } else {
        setNotice("There are no pending attendance entries to synchronise.");
      }
    } catch {
      setNotice("The saved register is waiting for a stable connection.");
    }
  }

  async function saveAttendance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lease || !register || register.locked) return;

    setSaving(true);
    setError("");
    setNotice("");

    try {
      const currentLease = await getActiveOfflineLease();
      if (
        !currentLease ||
        currentLease.userId !== lease.userId ||
        currentLease.schoolId !== lease.schoolId
      ) {
        throw new Error("Offline access has expired. Reconnect and sign in to ATIS before saving.");
      }

      const records = register.students.map((student) => ({
        student_id: student.id,
        status: statuses[student.id] || "present",
        remark: remarks[student.id] || "",
      }));
      const payload = {
        classId: register.classId,
        attendanceDate: register.attendanceDate,
        expectedUpdatedAt: register.expectedUpdatedAt,
        records,
        notes,
      };
      const cacheKey = "attendance:" + register.classId + ":" + register.attendanceDate;

      let operationId = register.pendingOperationId || "";
      if (operationId) {
        const replaced = await replaceOfflineOperationPayload(
          lease.userId,
          lease.schoolId,
          operationId,
          payload,
        );
        if (!replaced) operationId = "";
      }

      if (!operationId) {
        operationId = await enqueueOfflineOperation(
          lease.userId,
          lease.schoolId,
          "attendance",
          "save_daily_attendance",
          payload,
        );
      }

      const updatedRegister: CachedRegister = {
        ...register,
        initialRecords: records,
        initialNotes: notes,
        pendingOperationId: operationId,
        cachedAt: new Date().toISOString(),
      };

      await saveScopedOfflineData(
        lease.userId,
        lease.schoolId,
        cacheKey,
        updatedRegister,
      );
      setRegister(updatedRegister);
      setNotice(
        navigator.onLine
          ? "Attendance saved on this device. Checking synchronisation…"
          : "Attendance saved on this device. It will synchronise when internet returns.",
      );

      if (navigator.onLine) {
        const result = await syncOfflineQueue(lease.userId, lease.schoolId);
        const remaining = await listOfflineOperations(lease.userId, lease.schoolId);
        const stillQueued = remaining.some((item) => item.id === operationId);
        const refreshedRegister = await readScopedOfflineData<CachedRegister>(
          lease.userId,
          lease.schoolId,
          cacheKey,
        );

        if (!stillQueued && refreshedRegister) {
          setRegister(refreshedRegister);
        }

        if (result.conflicts > 0) {
          setNotice("The register is safely saved on this device, but the server requires a review: " + (remaining.find((item) => item.id === operationId)?.lastError || "Please reconnect and review the class register."));
        } else if (!stillQueued) {
          setNotice("Attendance saved and synchronised successfully.");
        } else {
          setNotice("Attendance remains saved on this device and is waiting to synchronise.");
        }
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Attendance could not be saved on this device.");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <main className="offline-workspace"><div className="notice">Opening the prepared attendance register…</div></main>;
  }

  if (error && !register) {
    return (
      <main className="offline-workspace">
        <div className="offline-workspace-brand">
          <img src="/atis-pwa-icon.svg" alt="ATIS" width="44" height="44" />
          <strong>ATIS · Offline attendance</strong>
        </div>
        <div className="notice error">{error}</div>
        <a className="button secondary" href="/attendance">Return to ATIS</a>
      </main>
    );
  }

  if (!register || !lease) return null;

  return (
    <main className="offline-workspace">
      <div className="offline-workspace-brand">
        <img src="/atis-pwa-icon.svg" alt="ATIS" width="44" height="44" />
        <div>
          <strong>ATIS · Offline attendance</strong>
          <small>{lease.fullName} · Access expires {new Date(lease.expiresAt).toLocaleTimeString()}</small>
        </div>
        <span className={online ? "connection-status is-online" : "connection-status is-offline"}>
          <span className="connection-status-dot" aria-hidden="true" />
          {online ? "Online" : "Offline"}
        </span>
      </div>

      <div className="page-head">
        <div>
          <div className="eyebrow">Prepared class register</div>
          <h1>{register.className}</h1>
          <p>{register.attendanceDate} · {register.students.length} students · Cached {new Date(register.cachedAt).toLocaleString()}</p>
        </div>
        <a className="button secondary" href="/attendance">Back to ATIS</a>
      </div>

      {notice ? <div className="notice success">{notice}</div> : null}
      {error ? <div className="notice error">{error}</div> : null}
      {register.locked ? (
        <div className="notice">This register was locked when it was last downloaded. It is read-only offline.</div>
      ) : null}

      <form onSubmit={saveAttendance}>
        <div className="attendance-toolbar">
          <div className="attendance-counts">
            <span><b>{counts.present}</b> Present</span>
            <span><b>{counts.absent}</b> Absent</span>
            <span><b>{counts.late}</b> Late</span>
            <span><b>{counts.excused}</b> Excused</span>
            <span><b>{counts.sick}</b> Sick</span>
          </div>
          <div className="action-row">
            <button className="button secondary compact" type="button" onClick={() => markAll("present")} disabled={register.locked}>Mark all present</button>
            <button className="button secondary compact" type="button" onClick={() => markAll("absent")} disabled={register.locked}>Mark all absent</button>
          </div>
        </div>

        <div className="attendance-list">
          {register.students.map((student, index) => {
            const fullStudentName = [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" ");
            const current = statuses[student.id] || "present";
            return (
              <article className="attendance-row" key={student.id}>
                <div className="attendance-student">
                  <span className="attendance-number">{index + 1}</span>
                  <div>
                    <strong>{fullStudentName}</strong>
                    <small>{student.admission_number || "No admission number"}</small>
                  </div>
                </div>
                <div className="attendance-status-buttons">
                  {OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      title={option.label}
                      className={"attendance-status " + option.value + (current === option.value ? " selected" : "")}
                      onClick={() => setStatuses((prev) => ({ ...prev, [student.id]: option.value }))}
                      disabled={register.locked}
                    >
                      <span>{option.short}</span>
                      <small>{option.label}</small>
                    </button>
                  ))}
                </div>
                <div className="attendance-remark">
                  <input
                    value={remarks[student.id] || ""}
                    onChange={(event) => setRemarks((prev) => ({ ...prev, [student.id]: event.target.value }))}
                    placeholder="Optional remark"
                    disabled={register.locked}
                  />
                </div>
              </article>
            );
          })}
        </div>

        <div className="attendance-notes">
          <div className="field">
            <label>Register notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Optional class-level note for this date"
              disabled={register.locked}
            />
          </div>
          {!register.locked ? (
            <div className="action-row">
              <button className="button" type="submit" disabled={saving}>
                {saving ? "Saving…" : "Save attendance on this device"}
              </button>
              <button className="button secondary" type="button" onClick={() => void syncNow()} disabled={!online || saving}>
                Sync now
              </button>
            </div>
          ) : null}
        </div>
      </form>

      <p className="muted">Offline entries remain on this browser profile until the server confirms synchronisation. If the class roster, teacher assignment, or register lock changes while disconnected, the entry will be flagged for review rather than silently overwritten.</p>
    </main>
  );
}
