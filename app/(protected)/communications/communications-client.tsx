"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  getSmsCreditBalanceAction,
  loadSmsRecipientsAction,
  refreshSmsDeliveryReportAction,
  sendSmsBatchAction,
} from "./actions";
import styles from "./communications.module.css";

type Category = "fee" | "general";

type SmsRecipient = {
  key: string;
  guardianName: string;
  phoneMasked: string;
  phoneLabel: string;
  studentNames: string;
  classNames: string;
  balance: number;
};

type SmsHistoryItem = {
  id: string;
  category: Category;
  sender_id: string;
  message_template: string;
  recipient_count: number;
  status: string;
  provider_batch_id: string | null;
  created_by: string;
  error_message: string | null;
  created_at: string;
  submitted_at: string | null;
  delivery_checked_at: string | null;
  canRefresh: boolean;
  statusCounts: Record<string, number>;
};

const DEFAULT_TEMPLATE =
  "Dear {$guardian}, our records show that {$students} have outstanding fees of GHS {$balance} for {$term}. Kindly contact the ATIS office to arrange payment. Thank you.";

function money(value: number) {
  return "GHS " + Number(value || 0).toFixed(2);
}

function statusLabel(value: string) {
  return value.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function CommunicationsClient(props: {
  terms: Array<{ id: string; name: string; isCurrent: boolean }>;
  classes: Array<{ id: string; name: string }>;
  initialTermId: string;
  schoolName: string;
  history: SmsHistoryItem[];
  databaseReady: boolean;
  databaseError: string;
  canSendFee: boolean;
  canSendGeneral: boolean;
}) {
  const router = useRouter();
  const [category, setCategory] = useState<Category>(props.canSendFee ? "fee" : "general");
  const [termId, setTermId] = useState(props.initialTermId);
  const [classId, setClassId] = useState("");
  const [recipients, setRecipients] = useState<SmsRecipient[]>([]);
  const [skippedNoPhone, setSkippedNoPhone] = useState(0);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [recipientError, setRecipientError] = useState("");
  const [template, setTemplate] = useState(DEFAULT_TEMPLATE);
  const [message, setMessage] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [refreshingBatch, setRefreshingBatch] = useState("");
  const [creditBalance, setCreditBalance] = useState<{ balance: number; model: string; currencyName: string | null; currencyCode: string | null } | null>(null);
  const [creditLoading, setCreditLoading] = useState(false);
  const [creditError, setCreditError] = useState("");

  const canSend = category === "fee" ? props.canSendFee : props.canSendGeneral;
  const senderId = category === "fee" ? "ATIS FEES" : "ATIS_GH";
  const selectedCount = selectedKeys.size;
  const allSelected = recipients.length > 0 && selectedCount === recipients.length;
  const activeTermName = props.terms.find((term) => term.id === termId)?.name || "the selected term";

  useEffect(() => {
    if (!canSend) {
      setRecipients([]);
      setSelectedKeys(new Set());
      return;
    }

    let active = true;
    setLoadingRecipients(true);
    setRecipientError("");
    setNotice(null);

    loadSmsRecipientsAction({ category, termId, classId })
      .then((result) => {
        if (!active) return;
        if (!result.ok) {
          setRecipients([]);
          setSelectedKeys(new Set());
          setRecipientError(result.error);
          return;
        }
        setRecipients(result.recipients);
        setSkippedNoPhone(result.skippedNoPhone);
        setSelectedKeys(new Set());
        setAcknowledged(false);
      })
      .catch(() => {
        if (!active) return;
        setRecipients([]);
        setSelectedKeys(new Set());
        setRecipientError("The recipient list could not be loaded. Please refresh the page.");
      })
      .finally(() => {
        if (active) setLoadingRecipients(false);
      });

    return () => {
      active = false;
    };
  }, [category, termId, classId, canSend]);

  const selectedRecipients = useMemo(
    () => recipients.filter((recipient) => selectedKeys.has(recipient.key)),
    [recipients, selectedKeys],
  );

  const previewRecipient = selectedRecipients[0] || recipients[0] || null;
  const previewText = category === "general"
    ? message
    : previewRecipient
      ? template.replace(/\{\$([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, key: string) => {
          const values: Record<string, string> = {
            guardian: previewRecipient.guardianName,
            students: previewRecipient.studentNames,
            balance: Number(previewRecipient.balance).toFixed(2),
            term: activeTermName,
            class: previewRecipient.classNames || "the school",
            school: props.schoolName,
          };
          return values[key] || "";
        })
      : template;

  function toggleRecipient(key: string) {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setAcknowledged(false);
  }

  function toggleAll() {
    setSelectedKeys(allSelected ? new Set() : new Set(recipients.map((recipient) => recipient.key)));
    setAcknowledged(false);
  }

  async function sendMessages() {
    if (!props.databaseReady) {
      setNotice({ kind: "error", text: "The SMS audit tables are not ready. The database migration must be applied before sending." });
      return;
    }
    if (!selectedCount || !acknowledged || !canSend) return;

    const text = category === "fee" ? template.trim() : message.trim();
    if (!text) {
      setNotice({ kind: "error", text: "Enter the message before sending." });
      return;
    }

    const confirmation =
      "You are about to send " + selectedCount + " SMS message(s) using " + senderId +
      ". This will consume SMS credits from the school's SMSOnlineGH account. Continue?";
    if (!window.confirm(confirmation)) return;

    const requestKey = idempotencyKey || window.crypto.randomUUID();
    setIdempotencyKey(requestKey);
    setSending(true);
    setNotice(null);

    try {
      const result = await sendSmsBatchAction({
        category,
        termId,
        classId,
        selectedRecipientKeys: Array.from(selectedKeys),
        template: category === "fee" ? template : undefined,
        message: category === "general" ? message : undefined,
        idempotencyKey: requestKey,
      });

      if (result.ok) {
        const duplicateText = result.duplicate ? "This request was already recorded; no second submission was made. " : "";
        setNotice({
          kind: "success",
          text: duplicateText + "SMS batch recorded: " + result.recipientCount + " recipient(s). Current status: " + statusLabel(result.status) + ".",
        });
        setSelectedKeys(new Set());
        setAcknowledged(false);
        setIdempotencyKey(window.crypto.randomUUID());
        router.refresh();
      } else {
        setNotice({ kind: "error", text: result.message });
        if (result.retryable) setIdempotencyKey(window.crypto.randomUUID());
        router.refresh();
      }
    } catch {
      setNotice({
        kind: "error",
        text: "The request response was interrupted. Check SMS history before trying again; the submission may have reached the provider.",
      });
    } finally {
      setSending(false);
    }
  }

  async function refreshCreditBalance() {
    setCreditLoading(true);
    setCreditError("");
    try {
      const result = await getSmsCreditBalanceAction();
      if (result.ok) {
        setCreditBalance({
          balance: result.balance,
          model: result.model,
          currencyName: result.currencyName,
          currencyCode: result.currencyCode,
        });
      } else {
        setCreditError(result.message);
      }
    } catch {
      setCreditError("The SMS account balance could not be checked.");
    } finally {
      setCreditLoading(false);
    }
  }

  async function refreshDelivery(batchId: string) {
    setRefreshingBatch(batchId);
    setNotice(null);
    try {
      const result = await refreshSmsDeliveryReportAction(batchId);
      if (result.ok) {
        setNotice({
          kind: "success",
          text: "Delivery report updated for " + result.updatedCount + " recipient(s). Batch status: " + statusLabel(result.status) + ".",
        });
        router.refresh();
      } else {
        setNotice({ kind: "info", text: result.message });
      }
    } catch {
      setNotice({ kind: "error", text: "The delivery report could not be refreshed. Existing statuses have not been changed." });
    } finally {
      setRefreshingBatch("");
    }
  }

  return (
    <div className={styles.page}>
      <div className="page-head">
        <div>
          <div className="eyebrow">School communication</div>
          <h1>Communications</h1>
          <p>Send controlled SMS messages to parents and guardians and review the submission and delivery history.</p>
        </div>
      </div>

      {!props.databaseReady ? (
        <div className="notice error">
          The SMS history or guardian phone-number setup is unavailable.
          Sending is disabled until the database setup is complete.
          {props.databaseError ? <small className={styles.errorDetail}>{props.databaseError}</small> : null}
        </div>
      ) : null}

      {notice ? <div className={"notice " + (notice.kind === "error" ? "error" : notice.kind === "success" ? "success" : "")}>{notice.text}</div> : null}

      {canSend ? (
        <section className="form-card">
          <div className={styles.sectionHeader}>
            <div>
              <div className="eyebrow">New message</div>
              <h2>{category === "fee" ? "Fee reminders" : "General communication"}</h2>
              <p>
                {category === "fee"
                  ? "Fee reminders use the combined current-term outstanding balance and remaining imported arrears."
                  : "Send a general school notice to the selected parent and guardian contacts."}
              </p>
            </div>
            <div className={styles.senderBox}>
              <span>Assigned sender ID</span>
              <strong>{senderId}</strong>
              <small>Set automatically by message category</small>
              {props.canSendGeneral ? (
                <div className={styles.creditRow}>
                  <span>SMS account credit</span>
                  <strong>
                    {creditBalance
                      ? creditBalance.model === "quantity"
                        ? creditBalance.balance.toLocaleString("en-GH") + " SMS credits"
                        : (creditBalance.currencyCode || creditBalance.currencyName || "Account") + " " + creditBalance.balance.toFixed(2)
                      : "Not checked"}
                  </strong>
                  <button type="button" onClick={refreshCreditBalance} disabled={creditLoading}>
                    {creditLoading ? "Checking…" : "Check balance"}
                  </button>
                  {creditError ? <small>{creditError}</small> : null}
                </div>
              ) : null}
            </div>
          </div>

          <div className={styles.tabs}>
            {props.canSendFee ? (
              <button
                type="button"
                className={category === "fee" ? styles.activeTab : styles.tab}
                onClick={() => setCategory("fee")}
              >
                Fee reminders
              </button>
            ) : null}
            {props.canSendGeneral ? (
              <button
                type="button"
                className={category === "general" ? styles.activeTab : styles.tab}
                onClick={() => setCategory("general")}
              >
                General messages
              </button>
            ) : null}
          </div>

          <div className={styles.filters}>
            {category === "fee" ? (
              <div className="field">
                <label htmlFor="sms-term">Term</label>
                <select id="sms-term" value={termId} onChange={(event) => setTermId(event.target.value)}>
                  {props.terms.map((term) => (
                    <option key={term.id} value={term.id}>{term.name}{term.isCurrent ? " · Current" : ""}</option>
                  ))}
                </select>
              </div>
            ) : null}
            <div className="field">
              <label htmlFor="sms-class">Class filter</label>
              <select id="sms-class" value={classId} onChange={(event) => setClassId(event.target.value)}>
                <option value="">All classes</option>
                {props.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </div>
            <div className={styles.filterNote}>
              <strong>{loadingRecipients ? "Loading contacts…" : recipients.length + " eligible phone number(s)"}</strong>
              <span>{skippedNoPhone} linked guardian record(s) without a valid Ghana mobile number</span>
              <span>Each number is listed separately; duplicate numbers shared across guardians are combined.</span>
            </div>
          </div>

          {category === "fee" ? (
            <div className="field">
              <label htmlFor="sms-template">Fee reminder template</label>
              <textarea
                id="sms-template"
                rows={4}
                maxLength={1000}
                value={template}
                onChange={(event) => setTemplate(event.target.value)}
                placeholder="Write the fee reminder. Use placeholders such as {$guardian}, {$students}, {$balance}, {$term}, {$class} and {$school}."
              />
              <small className="muted">Supported placeholders: {"{$guardian}"}, {"{$students}"}, {"{$balance}"}, {"{$term}"}, {"{$class}"}, {"{$school}"}.</small>
            </div>
          ) : (
            <div className="field">
              <label htmlFor="sms-message">General message</label>
              <textarea
                id="sms-message"
                rows={4}
                maxLength={1000}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="Type the school announcement or notice."
              />
            </div>
          )}

          <div className={styles.preview}>
            <div>
              <strong>Message preview</strong>
              <small>{previewRecipient ? "Preview based on " + previewRecipient.guardianName : "Select a recipient to personalise the preview."}</small>
            </div>
            <p>{previewText || "Your message preview will appear here."}</p>
          </div>

          <div className={styles.recipientToolbar}>
            <div>
              <strong>{selectedCount} selected</strong>
              <span>of {recipients.length} eligible phone numbers</span>
            </div>
            <button type="button" className="button secondary compact" onClick={toggleAll} disabled={!recipients.length || loadingRecipients}>
              {allSelected ? "Clear selection" : "Select all eligible"}
            </button>
          </div>

          {recipientError ? <div className="notice error">{recipientError}</div> : null}

          <div className={styles.tableWrap}>
            <table className={styles.recipientTable}>
              <thead>
                <tr>
                  <th aria-label="Select recipient"></th>
                  <th>Parent / Guardian</th>
                  <th>Phone number</th>
                  <th>Student(s)</th>
                  <th>Class</th>
                  {category === "fee" ? <th>Combined due</th> : null}
                </tr>
              </thead>
              <tbody>
                {recipients.map((recipient) => (
                  <tr key={recipient.key}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={"Select " + recipient.guardianName + " " + recipient.phoneLabel + " " + recipient.phoneMasked}
                        checked={selectedKeys.has(recipient.key)}
                        onChange={() => toggleRecipient(recipient.key)}
                      />
                    </td>
                    <td><strong>{recipient.guardianName}</strong></td>
                    <td>
                      <div>
                        <strong>{recipient.phoneMasked}</strong>
                        <small className="muted">{recipient.phoneLabel}</small>
                      </div>
                    </td>
                    <td>{recipient.studentNames}</td>
                    <td>{recipient.classNames || "—"}</td>
                    {category === "fee" ? <td><strong>{money(recipient.balance)}</strong></td> : null}
                  </tr>
                ))}
                {!loadingRecipients && !recipientError && !recipients.length ? (
                  <tr><td colSpan={category === "fee" ? 6 : 5} className={styles.emptyCell}>No eligible parent or guardian contacts were found for this selection.</td></tr>
                ) : null}
                {loadingRecipients ? (
                  <tr><td colSpan={category === "fee" ? 6 : 5} className={styles.emptyCell}>Loading recipient list…</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <div className={styles.sendFooter}>
            <label className={styles.acknowledgement}>
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              <span>I have reviewed the recipients and understand that sending SMS will use the school's SMSOnlineGH credits.</span>
            </label>
            <button
              type="button"
              className="button"
              onClick={sendMessages}
              disabled={
                sending ||
                loadingRecipients ||
                !selectedCount ||
                selectedCount > 500 ||
                !acknowledged ||
                !props.databaseReady ||
                !((category === "fee" ? template : message).trim())
              }
            >
              {sending ? "Submitting…" : "Send " + selectedCount + " SMS"}
            </button>
          </div>
        </section>
      ) : (
        <section className="form-card">
          <h2>Message history</h2>
          <p className="muted">Your account has read-only access to the SMS batch history.</p>
        </section>
      )}

      <section className={styles.historySection}>
        <div className={styles.historyHeading}>
          <div>
            <div className="eyebrow">Audit trail</div>
            <h2>Recent SMS history</h2>
            <p>Submission and delivery status are recorded separately. A submitted message is not necessarily delivered.</p>
          </div>
          <button type="button" className="button secondary compact" onClick={() => router.refresh()}>Refresh history</button>
        </div>

        {props.history.length ? (
          <div className={styles.historyList}>
            {props.history.map((batch) => {
              const counts = batch.statusCounts || {};
              const delivered = counts.delivered || 0;
              const failed = counts.failed || 0;
              const submitted = counts.submitted || 0;
              const unknown = counts.unknown || 0;
              return (
                <article key={batch.id} className={styles.historyItem}>
                  <div className={styles.historyTop}>
                    <div className={styles.historyTitle}>
                      <span className={batch.category === "fee" ? styles.feeTag : styles.generalTag}>
                        {batch.category === "fee" ? "Fee reminder" : "General"}
                      </span>
                      <strong>{batch.sender_id}</strong>
                      <span className={styles.statusTag}>{statusLabel(batch.status)}</span>
                    </div>
                    <small>{new Date(batch.created_at).toLocaleString("en-GH")}</small>
                  </div>
                  <p className={styles.historyMessage}>{batch.message_template}</p>
                  <div className={styles.historyMeta}>
                    <span>{batch.recipient_count} recipient(s)</span>
                    {props.canSendFee || props.canSendGeneral ? (
                      <>
                        <span>{delivered} delivered</span>
                        <span>{submitted} submitted</span>
                        <span>{failed} failed</span>
                        {unknown ? <span>{unknown} unknown</span> : null}
                      </>
                    ) : null}
                    {batch.delivery_checked_at ? <span>Report checked {new Date(batch.delivery_checked_at).toLocaleString("en-GH")}</span> : null}
                  </div>
                  {batch.error_message ? <div className={styles.batchError}>{batch.error_message}</div> : null}
                  {batch.canRefresh && batch.provider_batch_id ? (
                    <div className={styles.historyActions}>
                      <button
                        type="button"
                        className="button secondary compact"
                        onClick={() => refreshDelivery(batch.id)}
                        disabled={refreshingBatch === batch.id}
                      >
                        {refreshingBatch === batch.id ? "Checking…" : "Refresh delivery report"}
                      </button>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : (
          <div className={styles.emptyHistory}>No SMS messages have been recorded yet.</div>
        )}
      </section>
    </div>
  );
}
