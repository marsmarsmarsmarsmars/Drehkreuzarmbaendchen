import React from "react";
import i18n from "../i18n/de.json";

export default function Guide() {
  return (
    <div className="p-4">
      <h2 className="text-2xl font-bold mb-4">{i18n["guide.title"]}</h2>
      <p className="mb-4">{i18n["guide.body"]}</p>
      <ul className="list-disc pl-6 space-y-1">
        <li>{i18n["login.link.setup"]}</li>
        <li>{i18n["dashboard.issue"]}</li>
        <li>{i18n["dashboard.return"]}</li>
      </ul>
    </div>
  );
}
