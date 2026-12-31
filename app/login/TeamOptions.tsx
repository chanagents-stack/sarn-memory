"use client";

import Link from "next/link";
import Icon from "@/components/Icon";
import { useSession } from "@/components/Session";
import styles from "./login.module.css";

export default function TeamOptions() {
  const session = useSession();
  if (session.kind !== "signed-in") return null;

  return (
    <Link href="/connect/embedding/" className={styles.teamOption}>
      <span>
        <strong>โมเดล Embedding</strong>
        <small>ตั้งค่าและทดสอบการเชื่อมต่อสำหรับผู้ดูแล</small>
      </span>
      <span aria-hidden="true"><Icon name="arrowRight" size={16} /></span>
    </Link>
  );
}
