import React, { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../services/api.ts";
import i18n from "../i18n/de.json";

export default function UserEdit() {
  const { userId } = useParams();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [role, setRole] = useState("staff");
  const [error, setError] = useState("");

  useEffect(() => {
    const fetchUser = async () => {
      try {
        const resp = await api.get(`/users/${userId}`);
        setUsername(resp.data.username);
        setRole(resp.data.role);
      } catch (e) {
        setError(e.response?.data?.detail || i18n["person.loadError"]);
      }
    };
    fetchUser();
  }, [userId]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    try {
      await api.put(`/users/${userId}`, { username, password: "", role });
      navigate("/users");
    } catch (err) {
      setError(err.response?.data?.detail || i18n["users.edit.error"]);
    }
  };

  return (
    <div className="max-w-md mx-auto mt-8 p-4 border rounded">
      <h2 className="text-xl font-bold mb-4">{i18n["users.edit.title"]}</h2>
      {error && <div className="text-red-600 mb-2">{error}</div>}
      <form onSubmit={handleSubmit}>
        <div className="mb-2">
          <label className="block" htmlFor="edit-user-username">{i18n["users.username"]}</label>
          <input id="edit-user-username" type="text" className="w-full p-2 rounded bg-moon-700 text-white" value={username} onChange={(e) => setUsername(e.target.value)} required />
        </div>
        <div className="mb-2">
          <label className="block" htmlFor="edit-user-role">{i18n["users.role"]}</label>
          <select id="edit-user-role" className="w-full p-2 rounded bg-moon-700 text-white" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="staff">{i18n["role.staff"]}</option>
            <option value="readonly">{i18n["role.readonly"]}</option>
            <option value="selfservice">{i18n["role.selfservice"]}</option>
            <option value="admin">{i18n["role.admin"]}</option>
          </select>
        </div>
        <button type="submit" id="user-save-button" className="bg-blue-500 text-white px-4 py-2 rounded">{i18n["users.edit.button"]}</button>
      </form>
    </div>
  );
}
