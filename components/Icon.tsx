import type { CSSProperties } from "react";

export type IconName =
  | "arrowRight"
  | "arrowUpRight"
  | "arrowDown"
  | "lock"
  | "shield"
  | "cloud"
  | "book"
  | "spark"
  | "graph"
  | "check"
  | "copy"
  | "search"
  | "edit"
  | "close"
  | "menu"
  | "clock"
  | "link"
  | "vault"
  | "worker"
  | "key"
  | "file"
  | "layers"
  | "terminal"
  | "plus"
  | "chevronDown"
  | "external"
  | "info"
  | "refresh"
  | "save"
  | "user"
  | "logout"
  | "google";

type IconProps = {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
};

export default function Icon({ name, size = 18, className, style }: IconProps) {
  const base = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    className,
    style,
    "aria-hidden": true as const,
    focusable: "false" as const,
  };

  if (name === "google") {
    return (
      <svg {...base} fill="none">
        <path
          fill="#4285F4"
          d="M21.6 12.23c0-.71-.06-1.4-.19-2.05H12v3.88h5.38a4.6 4.6 0 0 1-2 3.02v2.5h3.24c1.9-1.74 2.98-4.31 2.98-7.35Z"
        />
        <path
          fill="#34A853"
          d="M12 22c2.7 0 4.97-.9 6.62-2.42l-3.24-2.5c-.9.6-2.05.96-3.38.96a5.9 5.9 0 0 1-5.55-4.08H3.1v2.57A10 10 0 0 0 12 22Z"
        />
        <path
          fill="#FBBC05"
          d="M6.45 13.96a6.02 6.02 0 0 1 0-3.84V7.55H3.1a10.04 10.04 0 0 0 0 8.98l3.35-2.57Z"
        />
        <path
          fill="#EA4335"
          d="M12 5.98c1.47 0 2.8.5 3.84 1.5l2.88-2.88A9.66 9.66 0 0 0 12 2a10 10 0 0 0-8.9 5.55l3.35 2.57A5.9 5.9 0 0 1 12 5.98Z"
        />
      </svg>
    );
  }

  const common = {
    ...base,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };

  switch (name) {
    case "arrowRight":
      return (
        <svg {...common}>
          <path d="M5 12h14M13 6l6 6-6 6" />
        </svg>
      );
    case "arrowUpRight":
      return (
        <svg {...common}>
          <path d="M7 17 17 7M8 7h9v9" />
        </svg>
      );
    case "arrowDown":
      return (
        <svg {...common}>
          <path d="M12 5v14M6 13l6 6 6-6" />
        </svg>
      );
    case "lock":
      return (
        <svg {...common}>
          <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
          <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2.5" />
        </svg>
      );
    case "shield":
      return (
        <svg {...common}>
          <path d="M12 3.5 19 6v5.5c0 4.4-2.9 7.8-7 9-4.1-1.2-7-4.6-7-9V6z" />
          <path d="m9 12 2.1 2.1L15.2 10" />
        </svg>
      );
    case "cloud":
      return (
        <svg {...common}>
          <path d="M7 18.5h10a4 4 0 0 0 .8-7.9A5.7 5.7 0 0 0 6.8 9.6 4.5 4.5 0 0 0 7 18.5Z" />
        </svg>
      );
    case "book":
      return (
        <svg {...common}>
          <path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h12.5v16H7a2.5 2.5 0 0 0-2.5 2.5z" />
          <path d="M4.5 5.5v16M8.5 7.5h7M8.5 11h5" />
        </svg>
      );
    case "spark":
      return (
        <svg {...common}>
          <path d="m11 3 1.7 4.8L17.5 9.5l-4.8 1.7L11 16l-1.7-4.8L4.5 9.5l4.8-1.7z" />
          <path d="m18.5 14.5.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
        </svg>
      );
    case "graph":
      return (
        <svg {...common}>
          <circle cx="6" cy="7" r="2.2" />
          <circle cx="18" cy="6" r="2.2" />
          <circle cx="12" cy="17" r="2.2" />
          <path d="m7.7 8.5 8.4-1.6M7.4 8.8l3.4 6.4M16.8 8.1l-3.5 6.8" />
        </svg>
      );
    case "check":
      return (
        <svg {...common}>
          <path d="m5 12.5 4.3 4.3L19 7" />
        </svg>
      );
    case "copy":
      return (
        <svg {...common}>
          <rect x="8" y="8" width="11" height="11" rx="2.2" />
          <path d="M16 8V6.2A2.2 2.2 0 0 0 13.8 4H6.2A2.2 2.2 0 0 0 4 6.2v7.6A2.2 2.2 0 0 0 6.2 16H8" />
        </svg>
      );
    case "search":
      return (
        <svg {...common}>
          <circle cx="10.8" cy="10.8" r="6.3" />
          <path d="m16 16 4.3 4.3" />
        </svg>
      );
    case "edit":
      return (
        <svg {...common}>
          <path d="M4.5 19.5h4l10-10a2.1 2.1 0 0 0 0-3l-1-1a2.1 2.1 0 0 0-3 0l-10 10z" />
          <path d="m13 7 4 4M11.5 19.5h8" />
        </svg>
      );
    case "close":
      return (
        <svg {...common}>
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      );
    case "menu":
      return (
        <svg {...common}>
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      );
    case "clock":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3 2" />
        </svg>
      );
    case "link":
      return (
        <svg {...common}>
          <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.4 1.4" />
          <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.4-1.4" />
        </svg>
      );
    case "vault":
      return (
        <svg {...common}>
          <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z" />
          <path d="m4 7.5 8 4.5 8-4.5M12 12v9" />
        </svg>
      );
    case "worker":
      return (
        <svg {...common}>
          <path d="M13.5 3.5 6 13.5h5L10.5 20.5 18 10.5h-5z" />
        </svg>
      );
    case "key":
      return (
        <svg {...common}>
          <circle cx="8.2" cy="15.8" r="3.7" />
          <path d="m10.8 13.2 8.7-8.7M16 8l2.5 2.5M18.5 5.5 21 8" />
        </svg>
      );
    case "file":
      return (
        <svg {...common}>
          <path d="M6.5 3.5h7l4 4V20.5h-11z" />
          <path d="M13.5 3.5v4h4M9.5 12h5M9.5 15.5h5" />
        </svg>
      );
    case "layers":
      return (
        <svg {...common}>
          <path d="m12 3.5 8.5 4.5L12 12.5 3.5 8z" />
          <path d="m4 12 8 4.2 8-4.2M4 16l8 4.2 8-4.2" />
        </svg>
      );
    case "terminal":
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
          <path d="m7 9 3 3-3 3M12.5 15H17" />
        </svg>
      );
    case "plus":
      return (
        <svg {...common}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case "chevronDown":
      return (
        <svg {...common}>
          <path d="m6 9 6 6 6-6" />
        </svg>
      );
    case "external":
      return (
        <svg {...common}>
          <path d="M14 4h6v6M20 4l-9 9M10 6H5.5A1.5 1.5 0 0 0 4 7.5v11A1.5 1.5 0 0 0 5.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14" />
        </svg>
      );
    case "info":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 11v5.2M12 7.8v.2" />
        </svg>
      );
    case "refresh":
      return (
        <svg {...common}>
          <path d="M19.5 8.5V4l-2.2 2.2A8 8 0 1 0 20 12" />
          <path d="M19.5 4H15" />
        </svg>
      );
    case "save":
      return (
        <svg {...common}>
          <path d="M5 4.5h11l3 3V20H5z" />
          <path d="M8 4.5v5h7v-5M8.5 20v-6h7v6" />
        </svg>
      );
    case "user":
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="3.5" />
          <path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" />
        </svg>
      );
    case "logout":
      return (
        <svg {...common}>
          <path d="M10 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19H10M14.5 8l4 4-4 4M9 12h9.5" />
        </svg>
      );
    default:
      return null;
  }
}
