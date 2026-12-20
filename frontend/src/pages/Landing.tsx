import { Architecture } from "../landing/Architecture";
import { FinalCTA } from "../landing/FinalCTA";
import { Footer } from "../landing/Footer";
import { Hero } from "../landing/Hero";
import { Intelligence } from "../landing/Intelligence";
import { Nav } from "../landing/Nav";
import { Problem } from "../landing/Problem";
import { Recovery } from "../landing/Recovery";
import { Safety } from "../landing/Safety";

export function Landing() {
  return (
    <>
      <Nav />
      <main>
        <Hero />
        <Problem />
        <Intelligence />
        <Recovery />
        <Safety />
        <Architecture />
        <FinalCTA />
      </main>
      <Footer />
    </>
  );
}
