import React, { useState, useEffect } from "react";
import { api } from "../services/api.ts";
import { useParams, useNavigate } from "react-router-dom";
import i18n from "../i18n/de.json";

export default function PersonEdit() {
  const { personId } = useParams();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const fetchPerson = async () => {
      try {
        const resp = await api.get(`/persons/${personId}`);
        setName(resp.data.name);
        setEmail(resp.data.email || "");
      } catch (err) {
        setError(err.response?.data?.detail || i18n["person.loadError"]);
      }
    };
    fetchPerson();
  }, [personId]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!name) {
      setError(i18n["people.nameRequired"]);
      return;
    }
    try {
      await api.put(`/persons/${personId}`, { name, email: email || undefined });
      alert(i18n["people.saved"]);
      navigate("/people");
    } catch (err) {
      setError(err.response?.data?.detail || i18n["people.saveError"]);
    }
  };

  return (
    <div className="max-w-md mx-auto mt-8 p-4 border rounded">
      <h2 className="text-xl font-bold mb-4">{i18n["people.edit.title"]}</h2>
      {error && <div className="text-red-600 mb-2">{error}</div>}
      <form onSubmit={handleSubmit}>
        <div className="mb-2">
          <label className="block" htmlFor="edit-person-name">{i18n["people.name"]}</label>
          <input id="edit-person-name" type="text" className="w-full p-2 rounded bg-moon-700 text-white" value={name} onChange={(e) => setName(e.target.value)} required />
        </div>
        <div className="mb-2">
          <label className="block" htmlFor="edit-person-email">{i18n["people.email"]}</label>
          <input id="edit-person-email" type="email" className="w-full p-2 rounded bg-moon-700 text-white" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <button type="submit" id="person-save-button" className="bg-blue-500 text-white px-4 py-2 rounded">{i18n["button.save"]}</button>
      </form>
    </div>
  );
}
