import React from "react";
import i18n from "../i18n/de.json";

export default function ConfirmDialog({ title, detail, confirmId, onConfirm, onClose }) {
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <div className="bg-moon-800 text-white p-4 rounded shadow-lg max-w-md w-full mx-4">
        <h3 className="text-xl font-semibold mb-2">{title}</h3>
        {detail && <p className="mb-3">{detail}</p>}
        <div className="mt-4 flex gap-2">
          <button
            id={confirmId}
            type="button"
            onClick={onConfirm}
            className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
          >
            {i18n["button.confirm"]}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
          >
            {i18n["button.cancel"]}
          </button>
        </div>
      </div>
    </div>
  );
}
