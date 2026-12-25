import React, { useEffect, useState } from "react";
import {
  addGroupMember,
  createGroup,
  deleteGroup,
  fetchGroups,
  fetchPersons,
  removeGroupMember,
  updateGroup,
} from "../services/api.ts";
import ConfirmDialog from "./ConfirmDialog.jsx";
import { useSessionDraft } from "../hooks/useSessionDraft.js";
import i18n from "../i18n/de.json";
import EmptyState from "./EmptyState.jsx";

export default function Groups() {
  const [groups, setGroups] = useState([]);
  const [persons, setPersons] = useState([]);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [errorByGroup, setErrorByGroup] = useState({});

  // Flüchtiger Entwurf: der neue Gruppename überlebt einen Maskenwechsel.
  const [newName, setNewName, clearDraft] = useSessionDraft("groups-new-name", "");
  const [renameValue, setRenameValue] = useState({});
  const [memberPersonId, setMemberPersonId] = useState({});
  const [toDelete, setToDelete] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    fetchGroups()
      .then(setGroups)
      .catch((e) => setError(e.response?.data?.detail || i18n["groups.loadError"]));
  };

  useEffect(() => {
    load();
    fetchPersons()
      .then(setPersons)
      .catch(() => setPersons([]));
  }, []);

  const fail = (e, id) => {
    if (id) {
      setErrorByGroup((m) => ({
        ...m,
        [id]: e.response?.data?.detail || i18n["error.generic"],
      }));
    } else {
      setError(e.response?.data?.detail || i18n["error.generic"]);
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError("");
    setInfo("");
    if (!newName.trim()) return;
    setBusy(true);
    try {
      await createGroup(newName.trim());
      setNewName("");
      clearDraft();
      setInfo(i18n["groups.created"].replace("{name}", newName.trim()));
      load();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (group) => {
    const name = (renameValue[group.id] ?? "").trim();
    if (busy || !name || name === group.name) return;
    setError("");
    setInfo("");
    setBusy(true);
    try {
      await updateGroup(group.id, name);
      setInfo(i18n["groups.renamed"].replace("{name}", name));
      setRenameValue((m) => ({ ...m, [group.id]: "" }));
      load();
    } catch (err) {
      fail(err, group.id);
    } finally {
      setBusy(false);
    }
  };

  const handleAddMember = async (group) => {
    const personId = Number(memberPersonId[group.id] || "");
    if (busy || !personId) return;
    setError("");
    setInfo("");
    setBusy(true);
    try {
      await addGroupMember(group.id, personId);
      setMemberPersonId((m) => ({ ...m, [group.id]: "" }));
      load();
    } catch (err) {
      const detail = err.response?.data?.detail || i18n["error.generic"];
      const msg = detail.includes("bereits Mitglied") ? i18n["groups.alreadyMember"] : detail;
      fail({ response: { data: { detail: msg } } }, group.id);
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveMember = async (group, personId) => {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await removeGroupMember(group.id, personId);
      load();
    } catch (err) {
      fail(err, group.id);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await deleteGroup(toDelete.id);
      setToDelete(null);
      load();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="w-full">
      <h2 className="text-2xl font-bold mb-4">{i18n["groups.title"]}</h2>
      {error && <p className="mb-3 text-red-400">{error}</p>}
      {info && <p className="mb-3 text-green-400">{info}</p>}

      <form
        onSubmit={handleCreate}
        className="bg-moon-800 text-white p-4 rounded mb-4 flex flex-wrap items-end gap-2"
      >
        <label className="block">
          <span className="block mb-1">{i18n["groups.create.title"]}</span>
          <input
            id="group-name"
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={i18n["groups.name"]}
            className="border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
          />
        </label>
        <button
          id="group-create-button"
          type="submit"
          disabled={busy || !newName.trim()}
          className="bg-moon-600 hover:bg-moon-500 disabled:opacity-50 text-white py-1 px-3 rounded"
        >
          {i18n["groups.create.button"]}
        </button>
      </form>

      {groups.length === 0 && <EmptyState icon="👬" text={i18n["groups.empty"]} />}

      <div className="space-y-4">
        {groups.map((g) => {
          const memberPersonIds = new Set(g.members.map((m) => m.person_id));
          const candidates = persons.filter((p) => !memberPersonIds.has(p.id));
          return (
            <div key={g.id} className="bg-moon-800 text-white p-4 rounded">
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <h3 className="text-lg font-semibold">{g.name}</h3>
                <input
                  id={`group-rename-${g.id}`}
                  type="text"
                  value={renameValue[g.id] ?? ""}
                  onChange={(e) => setRenameValue((m) => ({ ...m, [g.id]: e.target.value }))}
                  placeholder={i18n["groups.rename"]}
                  className="border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                />
                <button
                  id={`group-rename-save-${g.id}`}
                  type="button"
                  onClick={() => handleRename(g)}
                  disabled={busy}
                  className="bg-moon-500 hover:bg-moon-400 disabled:opacity-50 text-white py-1 px-2 rounded"
                >
                  {i18n["groups.saveName"]}
                </button>
                <button
                  id={`group-delete-${g.id}`}
                  type="button"
                  onClick={() => setToDelete(g)}
                  className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-2 rounded"
                >
                  {i18n["groups.delete"]}
                </button>
              </div>

              <h4 className="font-semibold mb-1">{i18n["groups.members"]}</h4>
              {g.members.length === 0 ? (
                <p className="mb-2 text-moon-200">{i18n["groups.members.empty"]}</p>
              ) : (
                <ul className="mb-2 space-y-1">
                  {g.members.map((m) => (
                    <li
                      key={m.person_id}
                      className="flex items-center justify-between border-b border-moon-700 pb-1"
                    >
                      <span>{m.person_name || "–"}</span>
                      <button
                        id={`group-member-remove-${g.id}-${m.person_id}`}
                        type="button"
                        onClick={() => handleRemoveMember(g, m.person_id)}
                        disabled={busy}
                        className="bg-moon-300 hover:bg-moon-200 text-black py-1 px-2 rounded"
                      >
                        {i18n["groups.remove"]}
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex flex-wrap items-end gap-2">
                <label className="block">
                  <span className="block mb-1">{i18n["groups.memberSelect"]}</span>
                  <select
                    id={`group-member-select-${g.id}`}
                    value={memberPersonId[g.id] ?? ""}
                    onChange={(e) =>
                      setMemberPersonId((m) => ({ ...m, [g.id]: e.target.value }))
                    }
                    className="border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                  >
                    <option value="">{i18n["groups.memberPlaceholder"]}</option>
                    {candidates.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  id={`group-member-add-${g.id}`}
                  type="button"
                  onClick={() => handleAddMember(g)}
                  disabled={busy || !memberPersonId[g.id]}
                  className="bg-moon-600 hover:bg-moon-500 disabled:opacity-50 text-white py-1 px-2 rounded"
                >
                  {i18n["groups.addMember"]}
                </button>
              </div>
              {errorByGroup[g.id] && (
                <p className="mt-2 text-red-400">{errorByGroup[g.id]}</p>
              )}
            </div>
          );
        })}
      </div>

      {toDelete && (
        <ConfirmDialog
          title={i18n["groups.delete"]}
          detail={i18n["groups.deleteConfirm"].replace("{name}", toDelete.name)}
          confirmId="group-delete-confirm-button"
          onClose={() => setToDelete(null)}
          onConfirm={handleDelete}
        />
      )}
    </div>
  );
}
