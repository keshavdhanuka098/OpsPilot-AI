import { HorizontalLogo } from "../brand/Logo";

export function Footer() {
  return (
    <footer className="border-t border-line/80 bg-obsidian">
      <div className="container-x flex flex-col gap-6 py-10 md:flex-row md:items-center md:justify-between">
        <HorizontalLogo height={26} />
        <p className="max-w-md font-mono text-[10px] uppercase leading-relaxed tracking-label text-mute md:text-right">
          Prototype figures are simulated, synthetic and illustrative. Not verified production outcomes.
        </p>
      </div>
    </footer>
  );
}
