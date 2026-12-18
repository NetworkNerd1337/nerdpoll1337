import { Link } from "react-router-dom";

export function Brand({ to = "/" }: { to?: string }) {
  return (
    <Link className="brand" to={to} aria-label="NerdPoll1337 home">
      <img src="/branding/networknerd1337.jpg" alt="" width={44} height={44} />
      <span className="brand-text">
        <strong>NerdPoll1337</strong>
        <span>by NetworkNerd1337</span>
      </span>
    </Link>
  );
}
