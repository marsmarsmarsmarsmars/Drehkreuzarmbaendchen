import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../services/api.ts";
import i18n from "../i18n/de.json";

export default function UsersList() {
  const [users, setUsers] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    const loadUsers = async () => {
      try {
        const resp = await api.get("/users");
        setUsers(resp.data);
      } catch (e) {
        setError(e.response?.data?.detail || i18n["users.loadError"]);
      }
    };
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

  const roleLabel = (role) => (role === "admin" ? i18n["role.admin"] : i18n["role.user"]);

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
            <th className="p-2 border">{i18n["users.column.actions"]}</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id} className="border-b">
              <td className="p-2 border">{u.id}</td>
              <td className="p-2 border">{u.username}</td>
              <td className="p-2 border">{roleLabel(u.role)}</td>
              <td className="p-2 border space-x-2">
                <Link to={`/users/${u.id}/edit`} className="text-blue-500 hover:underline">{i18n["users.edit"]}</Link>
                <button onClick={() => deleteUser(u.id)} className="text-red-500 hover:underline">{i18n["users.delete"]}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
