"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { saveAttendanceAction } from "@/app/(protected)/attendance/actions";
import {
  saveOfflineAccessLease,
  saveScopedOfflineData,
} from "@/lib/offline/store";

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

const OPTIONS: { value: AttendanceStatus; label: string; short: string }[] = [
  { value: "present", label: "Present", short: "P" },
  { value: "absent", label: "Absent", short: "A" },
  { value: "late", label: "Late", short: "L" },
  { value: "excused", label: "Excused", short: "E" },
  { value: "sick", label: "Sick", short: "S" },
];

export function AttendanceRegister({
  classId,
  attendanceDate,
  className,
  userId,
  schoolId,
  fullName,
  role,
  expectedUpdatedAt,
  students,
  initialRecords,
  initialNotes,
  locked,
}: {
  classId: string;
  attendanceDate: string;
  className: string;
  userId: string;
  schoolId: string;
  fullName: string;
  role: string;
  expectedUpdatedAt: string | null;
  students: StudentRow[];
  initialRecords: InitialRecord[];
  initialNotes: string;
  locked: boolean;
}) {
  const initialMap = new Map(initialRecords.map((r) => [r.student_id, r]));
  const [statuses, setStatuses] = useState<Record<string, AttendanceStatus>>(
    Object.fromEntries(
      students.map((s) => [s.id, initialMap.get(s.id)?.status || "present"]),
    ),
  );
  const [remarks, setRemarks] = useState<Record<string, string>>(
    Object.fromEntries(
      students.map((s) => [s.id, initialMap.get(s.id)?.remark || ""]),
    ),
  );
  const [offlineReady, setOfflineReady] = useState(false);
  const [offlinePreparationError, setOfflinePreparationError] = useState("");
  const [online, setOnline] = useState(true);
  const [notes, setNotes] = useState(initialNotes);
  const [networkNotice, setNetworkNotice] = useState("");
  const draftWriteRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let active = true;
    const cacheKey = "attendance:" + classId + ":" + attendanceDate;

    async function prepareOfflineRegister() {
      await saveOfflineAccessLease(userId, schoolId, fullName, role);
      await saveScopedOfflineData(userId, schoolId, cacheKey, {
        classId,
        attendanceDate,
        className,
        students,
        initialRecords,
        initialNotes,
        expectedUpdatedAt,
        locked,
        cachedAt: new Date().toISOString(),
      });
    }

    prepareOfflineRegister()
      .then(() => {
        if (active) setOfflineReady(true);
      })
      .catch((error) => {
        if (active) {
          setOfflinePreparationError(
            error instanceof Error ? error.message : "Offline register could not be prepared on this device.",
          );
        }
      });

    return () => {
      active = false;
    };
  }, [userId, schoolId, fullName, role, classId, attendanceDate, className, students, initialRecords, initialNotes, expectedUpdatedAt, locked]);

  useEffect(() => {
    const updateNetwork = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) setNetworkNotice("");
    };
    updateNetwork();
    window.addEventListener("online", updateNetwork);
    window.addEventListener("offline", updateNetwork);
    return () => {
      window.removeEventListener("online", updateNetwork);
      window.removeEventListener("offline", updateNetwork);
    };
  }, []);

  useEffect(() => {
    if (!offlineReady) return;
    const cacheKey = "attendance:" + classId + ":" + attendanceDate;
    const draftRecords = students.map((student) => ({
      student_id: student.id,
      status: statuses[student.id] || "present",
      remark: remarks[student.id] || "",
    }));
    const draft = {
      classId,
      attendanceDate,
      className,
      students,
      initialRecords: draftRecords,
      initialNotes: notes,
      expectedUpdatedAt,
      locked,
      cachedAt: new Date().toISOString(),
    };
    draftWriteRef.current = draftWriteRef.current
      .catch(() => undefined)
      .then(() => saveScopedOfflineData(userId, schoolId, cacheKey, draft))
      .catch(() => {
        setOfflinePreparationError("Your latest draft could not be saved locally. Keep this page open until it is saved.");
      });
  }, [offlineReady, userId, schoolId, classId, attendanceDate, className, students, statuses, remarks, notes, expectedUpdatedAt, locked]);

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

  const records = students.map((student) => ({
    student_id: student.id,
    status: statuses[student.id] || "present",
    remark: remarks[student.id] || "",
  }));

  function markAll(status: AttendanceStatus) {
    if (locked) return;
    setStatuses(
      Object.fromEntries(students.map((student) => [student.id, status])),
    );
  }

  const offlineHref =
    "/offline/attendance?class=" +
    encodeURIComponent(classId) +
    "&date=" +
    encodeURIComponent(attendanceDate);

  async function openOfflineWorkspace() {
    const newWindow = window.open("about:blank", "_blank");
    if (!newWindow) {
      setNetworkNotice("Allow pop-ups for ATIS to open the offline workspace.");
      return;
    }
    newWindow.opener = null;

    const cacheKey = "attendance:" + classId + ":" + attendanceDate;
    const latestRecords = students.map((student) => ({
      student_id: student.id,
      status: statuses[student.id] || "present",
      remark: remarks[student.id] || "",
    }));
    const latestDraft = {
      classId,
      attendanceDate,
      className,
      students,
      initialRecords: latestRecords,
      initialNotes: notes,
      expectedUpdatedAt,
      locked,
      cachedAt: new Date().toISOString(),
    };

    draftWriteRef.current = draftWriteRef.current
      .catch(() => undefined)
      .then(() => saveScopedOfflineData(userId, schoolId, cacheKey, latestDraft));

    try {
      await draftWriteRef.current;
      newWindow.location.href = offlineHref;
    } catch {
      newWindow.close();
      setOfflinePreparationError("The latest attendance draft could not be saved locally. Please try again.");
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (!online) {
      event.preventDefault();
      setNetworkNotice("Internet is unavailable. Your edits are being saved on this device; use the Offline workspace to continue.");
    }
  }

  return (
    <form action={saveAttendanceAction} onSubmit={handleSubmit}>
      <input type="hidden" name="class_id" value={classId} />
      <input type="hidden" name="attendance_date" value={attendanceDate} />
      <input type="hidden" name="expected_updated_at" value={expectedUpdatedAt || ""} />
      <input type="hidden" name="records_json" value={JSON.stringify(records)} />

      <div className="attendance-toolbar">
        <div className="attendance-counts">
          <span><b>{counts.present}</b> Present</span>
          <span><b>{counts.absent}</b> Absent</span>
          <span><b>{counts.late}</b> Late</span>
          <span><b>{counts.excused}</b> Excused</span>
          <span><b>{counts.sick}</b> Sick</span>
        </div>
        <div className="action-row">
          <button className="button secondary compact" type="button" onClick={() => markAll("present")} disabled={locked}>
            Mark all present
          </button>
          <button className="button secondary compact" type="button" onClick={() => markAll("absent")} disabled={locked}>
            Mark all absent
          </button>
          {offlineReady ? (
            <button className="button secondary compact" type="button" onClick={() => void openOfflineWorkspace()}>
              Open offline workspace
            </button>
          ) : (
            <span className="muted">{offlinePreparationError || "Preparing offline register…"}</span>
          )}
        </div>
      </div>

      <div className="attendance-list">
        {students.map((student, index) => {
          const fullStudentName = [student.first_name, student.middle_name, student.last_name]
            .filter(Boolean)
            .join(" ");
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
                    onClick={() =>
                      !locked &&
                      setStatuses((prev) => ({ ...prev, [student.id]: option.value }))
                    }
                    disabled={locked}
                  >
                    <span>{option.short}</span>
                    <small>{option.label}</small>
                  </button>
                ))}
              </div>

              <div className="attendance-remark">
                <input
                  value={remarks[student.id] || ""}
                  onChange={(event) =>
                    setRemarks((prev) => ({ ...prev, [student.id]: event.target.value }))
                  }
                  placeholder="Optional remark"
                  disabled={locked}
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
            name="notes"
            rows={2}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Optional class-level note for this date"
            disabled={locked}
          />
        </div>
        {!locked ? (
          <button className="button" type="submit" disabled={!online}>Save attendance</button>
        ) : (
          <div className="notice">This register is locked. Admin or Supervisor must unlock it before changes can be saved.</div>
        )}
        {!online ? (
          <div className="notice warning">
            {networkNotice || "Internet connection unavailable. Continue in the offline workspace."}
            {offlineReady ? (
              <button className="button secondary compact" type="button" onClick={() => void openOfflineWorkspace()}>
                Open offline workspace
              </button>
            ) : null}
          </div>
        ) : null}
        {offlineReady ? (
          <p className="muted">The class list and your latest edits are saved on this device. Open the offline workspace once while connected so its app files are also available without internet.</p>
        ) : null}
      </div>
    </form>
  );
}
