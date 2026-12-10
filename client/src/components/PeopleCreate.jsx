import React, { useState } from "react";
import { createPerson } from "../services/api.ts";
import i18n from "../i18n/de.json";

export default function PeopleCreate() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!name) {
      setError(i18n["people.nameRequired"]);
      return;
    }
    try {
      await createPerson(name, email);
      alert(i18n["people.created"].replace("{name}", name));
      setName("");
      setEmail("");
      setError("");
    } catch (err) {
      setError(err.response?.data?.detail || i18n["people.create.error"]);
    }
  };

  return (
    <div className="max-w-md mx-auto mt-8 p-4 border rounded">
      <h2 className="text-xl font-bold mb-4">{i18n["people.create.title"]}</h2>
      {error && <div className="text-red-600 mb-2">{error}</div>}
      <form onSubmit={handleSubmit}>
        <div className="mb-2">
          <label className="block" htmlFor="person-name">{i18n["people.name"]}</label>
          <input id="person-name" type="text" className="w-full p-2 rounded bg-moon-700 text-white" value={name} onChange={(e) => setName(e.target.value)} required />
        </div>
        <div className="mb-2">
          <label className="block" htmlFor="person-email">{i18n["people.email"]}</label>
          <input id="person-email" type="email" className="w-full p-2 rounded bg-moon-700 text-white" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <button type="submit" id="person-create-button" className="bg-blue-500 text-white px-4 py-2 rounded">{i18n["people.create.button"]}</button>
      </form>
    </div>
  );
}
