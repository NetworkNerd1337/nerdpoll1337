import { Field } from "./ui";

export type ProfileForm = { username: string; firstName: string; lastName: string; email: string; phone: string; notes: string };

export function ProfileFields({ form, onChange, usernameLocked }: { form: ProfileForm; onChange: (form: ProfileForm) => void; usernameLocked?: boolean }) {
  const set = (key: keyof ProfileForm) => (event: { target: { value: string } }) => onChange({ ...form, [key]: event.target.value });
  return (
    <div className="form-grid">
      <Field label="First name">
        <input value={form.firstName} onChange={set("firstName")} maxLength={80} autoComplete="given-name" />
      </Field>
      <Field label="Last name">
        <input value={form.lastName} onChange={set("lastName")} maxLength={80} autoComplete="family-name" />
      </Field>
      <Field label="Username" hint={usernameLocked ? "The built-in administrator's username cannot change." : "3 to 64 letters, digits, dot, dash, or underscore."}>
        <input value={form.username} onChange={set("username")} required minLength={3} maxLength={64} pattern="[A-Za-z0-9._\-]{3,64}" disabled={usernameLocked} autoComplete="username" />
      </Field>
      <Field label="Email address">
        <input type="email" value={form.email} onChange={set("email")} maxLength={254} autoComplete="email" />
      </Field>
      <Field label="Phone number">
        <input type="tel" value={form.phone} onChange={set("phone")} maxLength={40} autoComplete="tel" />
      </Field>
      <div className="wide">
        <Field label="Notes">
          <textarea value={form.notes} onChange={set("notes")} maxLength={4000} rows={3} />
        </Field>
      </div>
    </div>
  );
}
