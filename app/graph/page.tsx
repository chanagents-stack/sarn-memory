import type { Metadata } from "next";
import Graph from "./Graph";

export const metadata: Metadata = {
  title: "กราฟความรู้",
  robots: { index: false, follow: false },
};

export default function GraphPage() {
  return <Graph />;
}
