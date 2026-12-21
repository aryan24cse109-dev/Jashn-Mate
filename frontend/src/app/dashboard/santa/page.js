import { notFound } from "next/navigation";
import { santaReleased } from "@/lib/santa-release";
import SecretSantaApp from "@/components/santa/SecretSantaApp";

export const metadata = { title: "Secret Santa" };

export default function Page() {
  if (!santaReleased) notFound();
  return <SecretSantaApp />;
}
