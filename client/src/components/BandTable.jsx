import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelReserveBand,
  issueBand,
  reportBandLoss,
  restoreBand,
  undoAction,
  useAuth,
} from "../services/api.ts";
import i18n from "../i18n/de.json";
import IssueDialog from "./IssueDialog.jsx";
import ReturnDialog from "./ReturnDialog.jsx";
import ConfirmDialog from "./ConfirmDialog.jsx";
import ReserveDialog from "./ReserveDialog.jsx";
import SwapDialog from "./SwapDialog.jsx";
import WrongBandDialog from "./WrongBandDialog.jsx";
import BandHistoryModal, { formatDateTime } from "./BandHistoryModal.jsx";
import { onHotkey } from "../hooks/useHotkeys.js";

const STATUS_KEYS = {
  verfügbar: "dashboard.status.available",
  reserviert: "dashboard.status.reserved",
  ausgegeben: "dashboard.status.issued",
  verlust: "dashboard.status.lost",
};

const BTN = "py-1 px-2 rounded";
const BTN_PRIMARY = `bg-moon-600 hover:bg-moon-500 text-white ${BTN}`;
const BTN_DARK = `bg-moon-300 hover:bg-moon-200 text-black ${BTN}`;

// Nachgabe-Fenster für „Rückgängig"-Hinweis (Punkt 36): 5 Sekunden.
const UNDO_SNACK_MS = 5000;

/**
 * Gemeinsame Band-Tabelle (Dashboard und Armbändchen-Liste) inkl. aller
 * Aktions-Dialoge: ausgeben, zurücknehmen, reservieren, Reservierung
 * aufheben, Verlust melden, wieder auffinden, tauschen, „falsches
 * Bändchen", Historie.
 *
 * Runde 6: Rückgängig-Snackbar (Punkt 36), Tastaturkürzel N/R/V///Esc
 * (Punkt 39) und Korrektur „falsches Bändchen" (Punkt 37).
 */
export default function BandTable({ bands, onChanged }) {
  const [dialog, setDialog] = useState(null); // { type: "issue"|"return"|"reserve"|"swap"|"history"|"cancelReserve"|"loss"|"restore"|"wrongBand", band }
  const [error, setError] = useState("");
  const [undo, setUndo] = useState(null); // { actionId, label }
  const undoTimer = useRef(null);
  // Punkt 10: Nur-Lesen-Rolle sieht keine Schreib-Aktionen (das Backend
  // erzwingt es zusätzlich; hier geht es um Bedienbarkeit).
  const { role } = useAuth();
  const canWrite = role !== "readonly";

  const open = (type, band) => {
    setError("");
    setDialog({ type, band });
  };
  const close = () => setDialog(null);

  const runAction = async (fn) => {
    close();
    if (fn) await fn();
    onChanged();
  };

  // Rückgängig-Snackbar anzeigen (Punkt 36). Der Hinweis verschwindet
  // nach 5 Sekunden automatisch.
  const showUndo = useCallback((res, action) => {
    const actionId = res && res.audit_id;
    if (!actionId) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({ actionId, action });
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_SNACK_MS);
  }, []);

  useEffect(() => () => undoTimer.current && clearTimeout(undoTimer.current), []);

  const doUndo = async () => {
    if (!undo) return;
    const { actionId } = undo;
    setUndo(null);
    try {
      await undoAction(actionId);
      onChanged();
    } catch (e) {
      setError(e.response?.data?.detail || i18n["error.generic"]);
    }
  };

  // Tastaturkürzel (Punkt 39): N = Ausgabe, R = Rückgabe, V = Verlust,
  // Esc = Dialog schließen. Die Kürzel werden nur ausgelöst, wenn der
  // Fokus nicht in einem Textfeld sitzt (siehe useHotkeys).
  useEffect(
    () =>
      onHotkey((name) => {
        if (!canWrite) return;
        if (name === "esc") {
          close();
          return;
        }
        if (dialog) return; // ein offener Dialog schluckt weitere Kürzel
        if (name === "issue") {
          const b = bands.find((x) => x.status === "verfügbar");
          if (b) open("issue", b);
        } else if (name === "return" || name === "loss") {
          const b = bands.find((x) => x.status === "ausgegeben");
          if (b) open(name === "return" ? "return" : "loss", b);
        }
      }),
    [bands, canWrite, dialog]
  );

  return (
    <div className="overflow-x-auto">
      <table className="min-w-full bg-moon-800 dark:bg-slate-900 text-white">
        <thead>
          <tr>
            <th className="p-2 text-left">{i18n["bands.column.number"]}</th>
            <th className="p-2 text-left">{i18n["bands.column.status"]}</th>
            <th className="p-2 text-left">{i18n["bands.column.person"]}</th>
            <th className="p-2 text-left">{i18n["bands.column.issueDate"]}</th>
            <th className="p-2 text-left">{i18n["bands.column.returnDate"]}</th>
            <th className="p-2 text-left">{i18n["bands.column.actions"]}</th>
          </tr>
        </thead>
        <tbody>
          {bands.map((b) => (
            <tr key={b.id} className="border-b border-moon-700">
              <td className="p-2">{b.number}</td>
              <td className="p-2">{i18n[STATUS_KEYS[b.status]] || i18n["dashboard.status.unknown"]}</td>
              <td className="p-2">{b.person_name || "–"}</td>
              <td className="p-2 whitespace-nowrap">{formatDateTime(b.issued_date)}</td>
              <td className="p-2 whitespace-nowrap">{formatDateTime(b.returned_date)}</td>
              <td className="p-2 whitespace-nowrap space-x-2">
                {canWrite && b.status === "verfügbar" && (
                  <>
                    <button onClick={() => open("issue", b)} className={BTN_PRIMARY}>
                      {i18n["dashboard.issue"]}
                    </button>
                    <button onClick={() => open("reserve", b)} className={BTN_PRIMARY}>
                      {i18n["dashboard.reserve"]}
                    </button>
                  </>
                )}
                {canWrite && b.status === "reserviert" && (
                  <button onClick={() => open("cancelReserve", b)} className={BTN_DARK}>
                    {i18n["dashboard.cancelReserve"]}
                  </button>
                )}
                {canWrite && b.status === "ausgegeben" && (
                  <>
                    <button onClick={() => open("return", b)} className={BTN_DARK}>
                      {i18n["dashboard.return"]}
                    </button>
                    <button onClick={() => open("loss", b)} className={BTN_PRIMARY}>
                      {i18n["dashboard.loss"]}
                    </button>
                    <button onClick={() => open("swap", b)} className={BTN_PRIMARY}>
                      {i18n["dashboard.swap"]}
                    </button>
                    <button
                      onClick={() => open("wrongBand", b)}
                      className={`bg-yellow-600 hover:bg-yellow-500 text-white ${BTN}`}
                      title={i18n["wrongband.title"]}
                    >
                      {i18n["wrongband.button"]}
                    </button>
                  </>
                )}
                {canWrite && b.status === "verlust" && (
                  <button onClick={() => open("restore", b)} className={BTN_PRIMARY}>
                    {i18n["dashboard.restore"]}
                  </button>
                )}
                <button onClick={() => open("history", b)} className={BTN_DARK}>
                  {i18n["dashboard.history"]}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {dialog && dialog.type === "issue" && (
        <IssueDialog band={dialog.band} onClose={close} onSaved={(res) => runAction(() => showUndo(res, "issue"))} />
      )}
      {dialog && dialog.type === "return" && (
        <ReturnDialog band={dialog.band} onClose={close} onSaved={(res) => runAction(() => showUndo(res, "return"))} />
      )}
      {dialog && dialog.type === "reserve" && (
        <ReserveDialog band={dialog.band} onClose={close} onSaved={() => runAction()} />
      )}
      {dialog && dialog.type === "swap" && (
        <SwapDialog band={dialog.band} onClose={close} onSaved={() => runAction()} />
      )}
      {dialog && dialog.type === "history" && (
        <BandHistoryModal band={dialog.band} onClose={close} />
      )}
      {dialog && dialog.type === "wrongBand" && (
        <WrongBandDialog
          band={dialog.band}
          bands={bands}
          onClose={close}
          onSaved={() => runAction()}
        />
      )}
      {dialog && dialog.type === "cancelReserve" && (
        <ConfirmDialog
          title={i18n["dashboard.cancelReserve"]}
          detail={`${i18n["modal.history.band"]} ${dialog.band.number}`}
          confirmId="confirm-save-button"
          onClose={close}
          onConfirm={() => runAction(() => cancelReserveBand(dialog.band.id).catch((e) => setError(e.response?.data?.detail || i18n["error.generic"])))}
        />
      )}
      {dialog && dialog.type === "loss" && (
        <ConfirmDialog
          title={i18n["dashboard.loss"]}
          detail={`${i18n["modal.history.band"]} ${dialog.band.number}`}
          confirmId="confirm-save-button"
          onClose={close}
          onConfirm={() => runAction(() => reportBandLoss(dialog.band.id).then((res) => showUndo(res, "loss")).catch((e) => setError(e.response?.data?.detail || i18n["error.generic"])))}
        />
      )}
      {dialog && dialog.type === "restore" && (
        <ConfirmDialog
          title={i18n["dashboard.restore"]}
          detail={`${i18n["modal.history.band"]} ${dialog.band.number}`}
          confirmId="confirm-save-button"
          onClose={close}
          onConfirm={() => runAction(() => restoreBand(dialog.band.id).catch((e) => setError(e.response?.data?.detail || i18n["error.generic"])))}
        />
      )}
      {error && (
        <p className="mt-3 text-red-400">{error}</p>
      )}
      {undo && (
        <div
          id="undo-snackbar"
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 bg-moon-900 text-white border border-moon-600 rounded shadow-lg px-4 py-2 dark:bg-slate-800"
          role="status"
        >
          <span>{i18n["undo.done"]}</span>
          <button
            type="button"
            id="undo-button"
            onClick={doUndo}
            className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
          >
            {i18n["undo.action"]}
          </button>
          <button
            type="button"
            onClick={() => setUndo(null)}
            className="text-moon-200 hover:text-white"
            aria-label={i18n["undo.dismiss"]}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
