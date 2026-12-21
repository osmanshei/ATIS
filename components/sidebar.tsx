"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { CurrentProfile } from "@/lib/auth";
import { navigationForRole } from "@/lib/rbac";
import { logoutAction } from "@/app/(protected)/logout-action";
import { clearActiveOfflineAccess } from "@/lib/offline/clear";

function NavIcon({ code }: { code: string }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };

  const icons: Record<string, React.ReactNode> = {
    DB: <svg {...common}><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></svg>,
    AD: <svg {...common}><path d="M6 3h9l3 3v15H6z"/><path d="M9 11h6M9 15h6M9 7h3"/></svg>,
    BO: <svg {...common}><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>,
    ST: <svg {...common}><circle cx="9" cy="8" r="3"/><path d="M3.5 20c.6-4 2.5-6 5.5-6s4.9 2 5.5 6"/><circle cx="17" cy="9" r="2"/><path d="M15.5 14c2.8.2 4.5 2 5 5"/></svg>,
    PG: <svg {...common}><circle cx="8" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M2.5 20c.6-4.2 2.5-6.3 5.5-6.3s4.9 2.1 5.5 6.3"/><path d="M14 14.5c3 .2 5 2 5.5 5.5"/></svg>,
    SF: <svg {...common}><circle cx="12" cy="8" r="3.5"/><path d="M5 21c.8-4.4 3.1-6.5 7-6.5s6.2 2.1 7 6.5"/></svg>,
    HR: <svg {...common}><rect x="3" y="6" width="18" height="14" rx="2"/><path d="M8 6V4h8v2M3 11h18"/></svg>,
    CL: <svg {...common}><path d="M4 5h16v14H4z"/><path d="M8 9h8M8 13h5"/></svg>,
    SU: <svg {...common}><path d="M4 5.5 12 3l8 2.5-8 2.5z"/><path d="M6 8v7c2 2 10 2 12 0V8"/></svg>,
    TA: <svg {...common}><path d="M4 4h16v6H4z"/><path d="M7 15h4v5H7zM13 15h4v5h-4z"/><path d="M12 10v3"/></svg>,
    TT: <svg {...common}><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 9h18M8 13h3M13 13h3M8 17h3M13 17h3"/></svg>,
    AT: <svg {...common}><path d="M5 4h14v17H5z"/><path d="M8 8h8"/><path d="m8 13 2 2 4-4"/></svg>,
    AS: <svg {...common}><path d="M4 4h16v16H4z"/><path d="M8 8h8M8 12h5M8 16h3"/><path d="m15 15 2 2 3-4"/></svg>,
    RS: <svg {...common}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>,
    FI: <svg {...common}><circle cx="12" cy="12" r="9"/><path d="M15.5 8.5c-.8-.8-2-1.2-3.4-1.2-1.9 0-3.1.9-3.1 2.2 0 1.4 1.2 1.9 3.2 2.3 2 .4 3.1.9 3.1 2.4 0 1.4-1.3 2.5-3.4 2.5-1.5 0-2.8-.5-3.7-1.4M12 5.5v13"/></svg>,
    FP: <svg {...common}><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 10h10M7 14h5"/><circle cx="17" cy="14" r="1"/></svg>,
    CM: <svg {...common}><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg>,
    PR: <svg {...common}><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>,
    SA: <svg {...common}><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/><path d="M7 4 5 6M17 4l2 2"/></svg>,
    FD: <svg {...common}><path d="M5 3v7c0 2 1.5 3 3 3V3M8 13v8M14 3v18M14 3c4 1 5 4 5 7s-1 5-5 6"/></svg>,
    PA: <svg {...common}><circle cx="8" cy="8" r="2.5"/><circle cx="16.5" cy="9" r="2"/><path d="M3 19c.5-3.6 2.2-5.4 5-5.4s4.5 1.8 5 5.4"/><path d="M14 14.5c3 .2 4.7 1.7 5.2 4.5"/></svg>,
    PO: <svg {...common}><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><circle cx="12" cy="13" r="2.2"/><path d="M8.5 20c.4-2.6 1.6-4 3.5-4s3.1 1.4 3.5 4"/></svg>,
    AC: <svg {...common}><circle cx="12" cy="8" r="3"/><path d="M5 21c.8-4.5 3.1-6.5 7-6.5s6.2 2 7 6.5"/></svg>,
    HI: <svg {...common}><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>,
    SE: <svg {...common}><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.7 2.9-.2-.1a1.7 1.7 0 0 0-1.8.1l-.2.1h-3.4l-.1-.2a1.7 1.7 0 0 0-1.5-1.1h-.2l-1.7-2.9.1-.2a1.7 1.7 0 0 0-.1-1.8l-.1-.2v-3.4l.2-.1a1.7 1.7 0 0 0 1.1-1.5v-.2l2.9-1.7.2.1a1.7 1.7 0 0 0 1.8-.1l.2-.1h3.4l.1.2a1.7 1.7 0 0 0 1.5 1.1h.2l1.7 2.9-.1.2a1.7 1.7 0 0 0 .1 1.8l.1.2v3.4z"/></svg>,
  };

  return <>{icons[code] || <span>{code}</span>}</>;
}

export function Sidebar({ profile, schoolLogoUrl }: { profile: CurrentProfile; schoolLogoUrl?: string | null }) {
  const pathname = usePathname();
  const items = navigationForRole(profile.role);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (signingOut) return;
    setSigningOut(true);
    const form = event.currentTarget.form;
    try {
      await clearActiveOfflineAccess();
    } catch {
      // Continue with server sign-out even if local storage is unavailable.
    }
    form?.requestSubmit();
  }

  return (
    <aside className={mobileOpen ? "sidebar mobile-open" : "sidebar"}>
      <div className="brand-row">
        <div className="brand-mark">
          <Image src={schoolLogoUrl || "/atis-logo.svg"} alt="ATIS" width={44} height={44} priority unoptimized />
        </div>
        <div className="brand-copy">
          <strong>ATIS</strong>
          <small>School Management</small>
        </div>
        <button
          className="mobile-nav-toggle"
          type="button"
          aria-expanded={mobileOpen}
          aria-controls="atis-primary-nav"
          onClick={() => setMobileOpen((open) => !open)}
        >
          {mobileOpen ? "Close menu" : "Menu"}
        </button>
      </div>

      <div className="nav-section-label">Workspace</div>
      <nav className="nav" id="atis-primary-nav">
        {items.map((item) => {
          const active =
            pathname === item.href ||
            (
              item.href !== "/dashboard" &&
              pathname.startsWith(item.href + "/") &&
              !(item.href === "/payroll" && pathname.startsWith("/payroll/attendance"))
            );
          const label =
            profile.role === "teacher" && item.href === "/teacher-assignments"
              ? "My Teaching"
              : profile.role === "teacher" && item.href === "/assessments"
                ? "My Assessments"
                : profile.role === "teacher" && item.href === "/results"
                  ? "My Results"
                  : profile.role === "parent" && item.href === "/portal"
                    ? "Parent Portal"
                    : profile.role === "student" && item.href === "/portal"
                      ? "Student Portal"
                      : item.label;

          return (
            <Link
              href={item.href}
              key={item.href}
              className={active ? "active" : undefined}
              onClick={() => setMobileOpen(false)}
            >
              <span className="nav-icon"><NavIcon code={item.short} /></span>
              <span>{label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="sidebar-footer">
        <div className="sidebar-user">
          <div className="avatar">{profile.full_name.slice(0, 1).toUpperCase()}</div>
          <div className="user-copy">
            <strong>{profile.full_name}</strong>
            <small>@{profile.username} · {profile.role}</small>
          </div>
        </div>
        <form action={logoutAction}>
          <button type="submit" onClick={handleSignOut} disabled={signingOut}>
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </form>
      </div>
    </aside>
  );
}
