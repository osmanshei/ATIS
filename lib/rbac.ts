import type { AppRole } from "@/lib/auth";

export type NavItem = {
  href: string;
  label: string;
  short: string;
  roles: AppRole[];
};

export const NAV_ITEMS: NavItem[] = [
  {
    href: "/dashboard",
    label: "Dashboard",
    short: "DB",
    roles: ["admin", "supervisor", "accountant", "teacher", "clerk", "staff", "student", "parent"],
  },
  {
    href: "/admissions",
    label: "Admissions",
    short: "AD",
    roles: ["admin", "supervisor", "clerk"],
  },
  {
    href: "/bulk-onboarding",
    label: "Bulk Onboarding",
    short: "BO",
    roles: ["admin", "supervisor", "clerk"],
  },
  {
    href: "/students",
    label: "Students",
    short: "ST",
    roles: ["admin", "supervisor", "clerk"],
  },
  {
    href: "/guardians",
    label: "Parents & Guardians",
    short: "PG",
    roles: ["admin", "supervisor", "clerk"],
  },
  {
    href: "/staff",
    label: "Staff",
    short: "SF",
    roles: ["admin", "supervisor"],
  },
  {
    href: "/staff/contracts",
    label: "Staff Appointments",
    short: "HR",
    roles: ["admin", "supervisor"],
  },
  {
    href: "/classes",
    label: "Classes & Class Groups",
    short: "CL",
    roles: ["admin", "supervisor", "clerk"],
  },
  {
    href: "/sections",
    label: "Colour Sections",
    short: "CS",
    roles: ["admin", "supervisor", "clerk"],
  },
  {
    href: "/subjects",
    label: "Subjects",
    short: "SU",
    roles: ["admin", "supervisor"],
  },
  {
    href: "/teacher-assignments",
    label: "Teacher Assignments",
    short: "TA",
    roles: ["admin", "supervisor", "teacher"],
  },
  {
    href: "/timetable",
    label: "Timetable",
    short: "TT",
    roles: ["admin", "supervisor", "teacher"],
  },
  {
    href: "/attendance",
    label: "Attendance",
    short: "AT",
    roles: ["admin", "supervisor", "teacher"],
  },
  {
    href: "/assessments",
    label: "Assessments",
    short: "AS",
    roles: ["admin", "supervisor", "teacher"],
  },
  {
    href: "/results",
    label: "Results & Reports",
    short: "RS",
    roles: ["admin", "supervisor", "teacher"],
  },
  {
    href: "/finance",
    label: "Finance",
    short: "FI",
    roles: ["admin", "supervisor", "accountant"],
  },
  {
    href: "/finance/payments",
    label: "Fee Payments",
    short: "FP",
    roles: ["clerk"],
  },
  {
    href: "/communications",
    label: "Communications",
    short: "CM",
    roles: ["admin", "supervisor", "accountant", "clerk"],
  },
  {
    href: "/payroll/attendance",
    label: "Device Attendance",
    short: "SA",
    roles: ["admin", "supervisor", "clerk"],
  },
  {
    href: "/payroll",
    label: "Payroll & Payslips",
    short: "PR",
    roles: ["admin", "supervisor", "accountant", "teacher", "clerk", "staff"],
  },
  {
    href: "/feeding",
    label: "Feeding",
    short: "FD",
    roles: ["admin", "supervisor", "accountant", "clerk"],
  },
  {
    href: "/portal-access",
    label: "Parent & Student Portals",
    short: "PA",
    roles: ["admin"],
  },
  {
    href: "/portal",
    label: "My Portal",
    short: "PO",
    roles: ["student", "parent"],
  },
  {
    href: "/historical-imports",
    label: "Historical Data Import",
    short: "HI",
    roles: ["admin"],
  },
  {
    href: "/settings",
    label: "School Settings",
    short: "SE",
    roles: ["admin"],
  },
  {
    href: "/account",
    label: "My Account",
    short: "AC",
    roles: ["admin", "supervisor", "accountant", "teacher", "clerk", "staff", "student", "parent"],
  },
];

export function navigationForRole(role: AppRole) {
  return NAV_ITEMS.filter((item) => item.roles.includes(role));
}
