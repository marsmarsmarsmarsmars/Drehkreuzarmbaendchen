import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, totpDisableUser } from "../services/api.ts";
import i18n from "../i18n/de.json";

export default function UsersList() {
  const [users, setUsers] = useState([]);
  const [error, setError] = useState(null);

  const loadUsers = async () => {
    try {
      const resp = await api.get("/users");
      setUsers(resp.data);
    } catch (e) {
      setError(e.response?.data?.detail || i18n["users.loadError"]);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const deleteUser = async (id) => {
    if (!window.confirm(i18n["users.deleteConfirm"])) return;
    try {
      await api.delete(`/users/${id}`);
      setUsers(users.filter((u) => u.id !== id));
    } catch (e) {
      alert(e.response?.data?.detail || i18n["users.deleteError"]);
    }
  };

  const disableTotp = async (id) => {
    if (!window.confirm(i18n["users.totp.disable"] + "?")) return;
    try {
      await totpDisableUser(id);
      setUsers((current) =>
        current.map((u) => (u.id === id ? { ...u, totp_enabled: false } : u)),
      );
      alert(i18n["users.totp.disabled"]);
    } catch (e) {
      alert(e.response?.data?.detail || i18n["users.deleteError"]);
    }
  };

  // Runde 2 (Punkt 10): admin / staff (Mitarbeiter) / readonly (Nur-Lesen) /
  // selfservice (Selbstbedienung); Legacy-Wert "user" wird backendseitig zu
  // "staff" normalisiert.
  const roleLabel = (role) => {
    if (role === "admin") return i18n["role.admin"];
    if (role === "readonly") return i18n["role.readonly"];
    if (role === "selfservice") return i18n["role.selfservice"];
    return i18n["role.staff"];
  };

  return (
    <div className="p-4">
      <h2 className="text-2xl font-bold mb-4">{i18n["users.title"]}</h2>
      {error && <div className="text-red-600 mb-2">{error}</div>}
      <Link to="/users/create" id="users-new-link" className="bg-blue-500 text-white px-4 py-2 rounded mb-4 inline-block">{i18n["users.new"]}</Link>
      <table className="w-full table-auto border-collapse">
        <thead className="bg-moon-700 text-white">
          <tr>
            <th className="p-2 border">{i18n["users.column.id"]}</th>
            <th className="p-2 border">{i18n["users.column.username"]}</th>
            <th className="p-2 border">{i18n["users.column.role"]}</th>
            <th className="p-2 border">{i18n["users.column.totp"]}</th>
            <th className="p-2 border">{i18n["users.column.actions"]}</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id} className="border-b">
              <td className="p-2 border">{u.id}</td>
              <td className="p-2 border">{u.username}</td>
              <td className="p-2 border">{roleLabel(u.role)}</td>
              <td className="p-2 border" id={`user-totp-${u.id}`}>
                {u.totp_enabled ? i18n["users.totp.enabled"] : "–"}
              </td>
              <td className="p-2 border space-x-2">
                <Link to={`/users/${u.id}/edit`} className="text-blue-500 hover:underline">{i18n["users.edit"]}</Link>
                {u.totp_enabled && (
                  <button onClick={() => disableTotp(u.id)} className="text-orange-500 hover:underline">{i18n["users.totp.disable"]}</button>
                )}
                <button onClick={() => deleteUser(u.id)} className="text-red-500 hover:underline">{i18n["users.delete"]}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
