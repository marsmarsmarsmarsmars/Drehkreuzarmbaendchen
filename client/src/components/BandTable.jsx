import React, { useState } from "react";
import {
  cancelReserveBand,
  issueBand,
  reportBandLoss,
  restoreBand,
  useAuth,
} from "../services/api.ts";
import i18n from "../i18n/de.json";
import IssueDialog from "./IssueDialog.jsx";
import ReturnDialog from "./ReturnDialog.jsx";
import ConfirmDialog from "./ConfirmDialog.jsx";
import ReserveDialog from "./ReserveDialog.jsx";
import SwapDialog from "./SwapDialog.jsx";
import BandHistoryModal, { formatDateTime } from "./BandHistoryModal.jsx";

const STATUS_KEYS = {
  verfügbar: "dashboard.status.available",
  reserviert: "dashboard.status.reserved",
  ausgegeben: "dashboard.status.issued",
  verlust: "dashboard.status.lost",
};

const BTN = "py-1 px-2 rounded";
const BTN_PRIMARY = `bg-moon-600 hover:bg-moon-500 text-white ${BTN}`;
const BTN_DARK = `bg-moon-300 hover:bg-moon-200 text-black ${BTN}`;

/**
 * Gemeinsame Band-Tabelle (Dashboard und Armbändchen-Liste) inkl. aller
 * Aktions-Dialoge: ausgeben, zurücknehmen, reservieren, Reservierung
 * aufheben, Verlust melden, wieder auffinden, tauschen, Historie.
 */
export default function BandTable({ bands, onChanged }) {
  const [dialog, setDialog] = useState(null); // { type: "issue"|"return"|"reserve"|"swap"|"history"|"cancelReserve"|"loss"|"restore", band }
  const [error, setError] = useState("");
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

  return (
    <div className="overflow-x-auto">
      <table className="min-w-full bg-moon-800 text-white">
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
        <IssueDialog band={dialog.band} onClose={close} onSaved={() => runAction()} />
      )}
      {dialog && dialog.type === "return" && (
        <ReturnDialog band={dialog.band} onClose={close} onSaved={() => runAction()} />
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
          onConfirm={() => runAction(() => reportBandLoss(dialog.band.id).catch((e) => setError(e.response?.data?.detail || i18n["error.generic"])))}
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
    </div>
  );
}
