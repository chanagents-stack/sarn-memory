import type { Metadata } from "next";
import WikiExplorer from "./WikiExplorer";

export const metadata: Metadata = {
  title: "Wiki เดโม",
  description:
    "ลองอ่านและเขียนหน้าความจำแบบ Markdown ใน Wiki เดโมของ SARN ซึ่งทำงานในเบราว์เซอร์และไม่บันทึกขึ้นเซิร์ฟเวอร์",
};

export default function WikiPage() {
  return <WikiExplorer />;
}
