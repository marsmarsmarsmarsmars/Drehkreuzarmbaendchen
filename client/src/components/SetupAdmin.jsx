import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../services/api.ts";
import i18n from "../i18n/de.json";

export default function SetupAdmin() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    try {
      // Create first admin user (no auth required when no users exist)
      await api.post("/users", { username, password, role: "admin" });
      navigate("/login");
    } catch (err) {
      setError(err.response?.data?.detail || i18n["setup.error"]);
    }
  };

  return (
    <div className="max-w-md mx-auto mt-10 p-4 border rounded">
      <h2 className="text-xl font-bold mb-4">{i18n["setup.title"]}</h2>
      {error && <div id="setup-error" className="text-red-600 mb-2">{error}</div>}
      <form onSubmit={handleSubmit}>
        <div className="mb-2">
          <label className="block" htmlFor="setup-username">{i18n["setup.username"]}</label>
          <input
            id="setup-username"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="w-full p-2 rounded bg-moon-700 text-white"
            required
          />
        </div>
        <div className="mb-2">
          <label className="block" htmlFor="setup-password">{i18n["setup.password"]}</label>
          <input
            id="setup-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full p-2 rounded bg-moon-700 text-white"
            required
          />
        </div>
        <button type="submit" id="setup-button" className="bg-blue-500 text-white px-4 py-2 rounded">
          {i18n["setup.button"]}
        </button>
      </form>
    </div>
  );
}
