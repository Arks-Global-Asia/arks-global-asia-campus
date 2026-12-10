import React, { useRef, useState } from "react";
import { ALERT_PRIORITIES } from "../shared/notifications.js";

export default function StaffAlertForm({ request, data, role, onSent, onCancel }) {
  const [scope, setScope] = useState("all");
  const [batchId, setBatchId] = useState("");
  const [selected, setSelected] = useState([]);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submission = useRef(null);
  const allowed = new Set(data.notification_batch_ids || []);
  const batches = data.batches.filter((batch) => allowed.has(batch.id));
  const enrolled = new Set(data.enrollments.filter((enrollment) => allowed.has(enrollment.batch_id)).map((enrollment) => enrollment.user_id));
  const term = search.trim().toLowerCase();
  const students = data.users.filter((user) => user.role === "student" && Number(user.active) === 1 && enrolled.has(user.id) &&
    (`${user.name} ${user.email}`.toLowerCase().includes(term) || selected.includes(user.id)))
    .sort((a, b) => a.name.localeCompare(b.name));

  async function send(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new window.FormData(event.currentTarget));
    const draft = { ...fields, scope, batch_id: batchId, student_ids: selected };
    const key = JSON.stringify(draft);
    if (submission.current?.key !== key) submission.current = { key, id: crypto.randomUUID() };
    setError("");
    setBusy(true);
    try {
      const result = await request("admin/send-alert", { ...draft, request_id: submission.current.id });
      onSent(result.count);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={send}>
      <fieldset disabled={busy} className="alert-fields">
        <label>Recipients
          <select value={scope} onChange={(event) => setScope(event.target.value)}>
            <option value="all">{role === "admin" ? "All enrolled students" : "Students in my assigned batches"}</option>
            <option value="batch">One batch</option>
            <option value="students">Selected students</option>
          </select>
        </label>
        {scope === "batch" && (
          <label>Batch
            <select value={batchId} onChange={(event) => setBatchId(event.target.value)} required>
              <option value="">Choose a batch</option>
              {batches.map((batch) => <option key={batch.id} value={batch.id}>{batch.name}</option>)}
            </select>
          </label>
        )}
        {scope === "students" && (
          <>
            <label>Find students
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
            </label>
            <p>{selected.length} selected (up to 100)</p>
            <div className="material-picker">
              {students.map((student) => (
                <label className="row gap" key={student.id}>
                  <input type="checkbox" checked={selected.includes(student.id)}
                    disabled={selected.length >= 100 && !selected.includes(student.id)}
                    onChange={(event) => setSelected((ids) => event.target.checked
                      ? [...ids, student.id] : ids.filter((id) => id !== student.id))} />
                  <span>{student.name} · {student.email}</span>
                </label>
              ))}
              {!students.length && <p>No matching students.</p>}
            </div>
          </>
        )}
        <label>Priority
          <select name="priority" defaultValue="normal">
            {Object.entries(ALERT_PRIORITIES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>Message<textarea name="message" required maxLength={600} rows={5} /></label>
      </fieldset>
      {!batches.length && <p>Alerts require a batch you’re allowed to message.</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="row gap wrap">
        <button className="button" type="submit" disabled={busy || !batches.length || (scope === "students" && !selected.length)}>
          {busy ? "Sending…" : "Send alert"}
        </button>
        <button className="button secondary" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
