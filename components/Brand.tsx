import Link from "next/link";
import styles from "./Brand.module.css";

export default function Brand({ inverted = false }: { inverted?: boolean }) {
  return (
    <Link
      href="/"
      className={`${styles.brand} ${inverted ? styles.inverted : ""}`}
      aria-label="SARN หน้าแรก"
    >
      <span className={styles.mark}>
        <svg viewBox="0 0 32 32" width="21" height="21" aria-hidden="true">
          <path
            d="M5 10.5c4-4.2 7.4 4.2 11 0s7-4.2 11 0M5 16c4-4.2 7.4 4.2 11 0s7-4.2 11 0M5 21.5c4-4.2 7.4 4.2 11 0s7-4.2 11 0"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      </span>
      <span className={styles.word}>
        sarn <em className={styles.thai}>สาน</em>
      </span>
    </Link>
  );
}
