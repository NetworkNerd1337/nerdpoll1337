import { useState, type FormEvent } from "react";
import { ProfileFields, type ProfileForm } from "../components/ProfileFields";
import { SsoCard } from "../components/SsoCard";
import { Banner, ExportLink, ConfirmButton, CopyButton, Empty, Field, Modal, PageHead, Pager, When, Dash } from "../components/ui";
import { del, errorText, get, post, put } from "../lib/api";
import { ROLE_CHOICES, ROLE_NAMES } from "../lib/roles";
import { useSession } from "../lib/session";
import { usePaged } from "../lib/paging";
import type { Role, User } from "../lib/types";
import { useLoad } from "../lib/useLoad";

export function UsersPage() {
  const { user: me, setUser } = useSession();
  const { data, error, reload } = useLoad(() => get<{ items: User[] }>("/users"), []);
  const paged = usePaged(data?.items, "");
  const [editing, setEditing] = useState<User | "new" | null>(null);
  const [message, setMessage] = useState("");
  const [temporary, setTemporary] = useState<{ username: string; password: string } | null>(null);
  const [actionError, setActionError] = useState("");

  const act = async (action: () => Promise<unknown>, done: string) => {
    setActionError("");
    setMessage("");
    try {
      await action();
      setMessage(done);
      await reload();
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };

  const resetPassword = (target: User) =>
    act(async () => {
      const res = await post<{ temporaryPassword?: string }>(`/users/${target.id}/password`, {});
      if (res.temporaryPassword) setTemporary({ username: target.username, password: res.temporaryPassword });
    }, `Reset the password for ${target.username}. They are signed out and must choose a new password.`);

  return (
    <>
      <PageHead title="Users" docs="users" lead="Administrators can change everything. Operators can see data and manage MIB files. Viewers can see data. Operators and viewers can run scans only if Settings allows it.">
        <ExportLink href="/api/users/export.csv" title="Each user's name, contact, role, and state. No password or MFA secret." />
        <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>
          Add user
        </button>
      </PageHead>
      <Banner>{error || actionError}</Banner>
      <Banner kind="ok">{message}</Banner>
      {temporary ? (
        <Banner kind="warn">
          <strong>One-time password for {temporary.username}:</strong> <code>{temporary.password}</code>
          <p className="small gap-top">Give it to them over a safe channel. It is not shown again, and they must change it at first sign-in.</p>
          <div className="row">
            <CopyButton text={temporary.password} />
            <button type="button" className="btn btn-small" onClick={() => setTemporary(null)}>
              Done
            </button>
          </div>
        </Banner>
      ) : null}
      <section className="card">
        {!data && !error ? <Empty>Loading users…</Empty> : null}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Contact</th>
                <th>Security</th>
                <th>Last sign-in</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {paged.shown.map((user) => (
                <tr key={user.id}>
                  <td>
                    <strong>{[user.firstName, user.lastName].filter(Boolean).join(" ") || user.username}</strong>
                    <div className="muted small mono">{user.username}</div>
                  </td>
                  <td>
                    <span className={`pill${user.role === "admin" ? " pill-accent" : ""}`}>{ROLE_NAMES[user.role]}</span>
                    {user.builtin ? <div className="muted small">Built-in</div> : null}
                  </td>
                  <td className="small">
                    {user.email || <Dash />}
                    {user.phone ? <div className="muted">{user.phone}</div> : null}
                  </td>
                  <td>
                    <div className="chips">
                      {user.disabled ? <span className="pill pill-bad">Disabled</span> : null}
                      {user.locked ? <span className="pill pill-warn">Locked</span> : null}
                      {user.sso ? (
                        <span className="pill pill-accent" title="Signs in through the identity provider, which keeps their password and second factor.">
                          Single sign-on
                        </span>
                      ) : user.mfaEnabled ? (
                        <span className="pill pill-ok">2FA on</span>
                      ) : (
                        <span className="pill">2FA off</span>
                      )}
                      {user.mustChangePassword ? <span className="pill pill-warn">Must change password</span> : null}
                    </div>
                  </td>
                  <td className="small">
                    <When at={user.lastLoginAt} />
                  </td>
                  <td className="actions wrap pairs">
                    <button type="button" className="btn btn-small" onClick={() => setEditing(user)}>
                      Edit
                    </button>
                    {user.locked ? (
                      <button type="button" className="btn btn-small" onClick={() => void act(() => post(`/users/${user.id}/unlock`), `Unlocked ${user.username}.`)}>
                        Unlock
                      </button>
                    ) : null}
                    {user.id !== me?.id && !user.sso ? (
                      <ConfirmButton
                        className="btn btn-small"
                        label="Reset password"
                        question={`Reset the password for ${user.username}? They are signed out everywhere.`}
                        onConfirm={() => resetPassword(user)}
                      />
                    ) : null}
                    {user.mfaEnabled && user.id !== me?.id ? (
                      <ConfirmButton
                        className="btn btn-small"
                        label="Reset 2FA"
                        question={`Turn off two-factor sign-in for ${user.username}? They can set it up again from their profile.`}
                        onConfirm={() => act(() => post(`/users/${user.id}/mfa/reset`), `Two-factor sign-in is off for ${user.username}.`)}
                      />
                    ) : null}
                    {!user.builtin && user.id !== me?.id ? (
                      <ConfirmButton label="Delete" question={`Delete ${user.username}? This cannot be undone.`} onConfirm={() => act(() => del(`/users/${user.id}`), `Deleted ${user.username}.`)} />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager state={paged.state} total={paged.total} label="User pages" />
      </section>
      <SsoCard />
      {editing ? (
        <UserForm
          user={editing === "new" ? null : editing}
          self={editing !== "new" && editing.id === me?.id}
          onClose={() => setEditing(null)}
          onSaved={(saved, password) => {
            setEditing(null);
            setActionError("");
            // Editing yourself here changes the name in the sidebar too.
            if (saved.id === me?.id) setUser(saved);
            setMessage(`Saved ${saved.username}.`);
            if (password) setTemporary({ username: saved.username, password });
            void reload();
          }}
        />
      ) : null}
    </>
  );
}

function UserForm({ user, self, onClose, onSaved }: { user: User | null; self: boolean; onClose: () => void; onSaved: (user: User, temporaryPassword?: string) => void }) {
  const [form, setForm] = useState<ProfileForm>({
    username: user?.username ?? "",
    firstName: user?.firstName ?? "",
    lastName: user?.lastName ?? "",
    email: user?.email ?? "",
    phone: user?.phone ?? "",
    notes: user?.notes ?? "",
  });
  const [role, setRole] = useState<Role>(user?.role ?? "user");
  const [disabled, setDisabled] = useState(user?.disabled ?? false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const protectedAccount = !!user?.builtin || self;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (user) {
        const body: Record<string, unknown> = { ...form };
        if (user.builtin) delete body.username;
        if (!protectedAccount) Object.assign(body, { role, disabled });
        const res = await put<{ user: User }>(`/users/${user.id}`, body);
        onSaved(res.user);
      } else {
        const res = await post<{ user: User; temporaryPassword?: string }>("/users", { ...form, role, ...(password ? { password, mustChangePassword: true } : {}) });
        onSaved(res.user, res.temporaryPassword);
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={user ? `Edit ${user.username}` : "Add user"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      <form onSubmit={submit} className="stack">
        <ProfileFields form={form} onChange={setForm} usernameLocked={user?.builtin} />
        <div className="form-grid">
          <Field
            label="Role"
            hint={
              protectedAccount
                ? user?.builtin
                  ? "The built-in administrator always stays an administrator."
                  : "You cannot change your own role."
                : user?.sso
                  ? "Single sign-on sets the role from the user's groups at each sign-in."
                  : undefined
            }
          >
            <select value={role} onChange={(event) => setRole(event.target.value as Role)} disabled={protectedAccount}>
              {ROLE_CHOICES.map((choice) => (
                <option key={choice.role} value={choice.role}>
                  {choice.label}
                </option>
              ))}
            </select>
          </Field>
          {user ? (
            <label className="check">
              <input type="checkbox" checked={disabled} onChange={(event) => setDisabled(event.target.checked)} disabled={protectedAccount} />
              <span>Disabled (cannot sign in)</span>
            </label>
          ) : (
            <Field label="Initial password" hint="Leave empty to generate a one-time password. Either way they change it at first sign-in.">
              <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={12} maxLength={256} autoComplete="new-password" />
            </Field>
          )}
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : user ? "Save user" : "Create user"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
