// Cloud providers' marks in the model picker, one colour: drawn in the text colour (currentColor) at the text's size
// (1em), so every theme shows them like the rest of the window. Not the owner's brand (that lives in @chris/brand).
// Groq: its "g", as Lobe Icons draws it in one colour (MIT, github.com/lobehub/lobe-icons src/Groq/components/Mono.tsx).
// Gemini: its sparkle, as Simple Icons draws it (CC0, icons/googlegemini.svg).
import type { SVGProps } from "react";

export type Logo = (props: SVGProps<SVGSVGElement>) => React.JSX.Element;

const mark = (viewBox: string, d: string, label: string): Logo =>
  function Logo(props: SVGProps<SVGSVGElement>) {
    return (
      <svg viewBox={viewBox} fill="currentColor" role="img" aria-label={label} className="inline-block size-[1em] shrink-0" {...props}>
        <path d={d} />
      </svg>
    );
  };

export const GroqLogo = mark("0 0 24 24", "M12.036 2c-3.853-.035-7 3-7.036 6.781-.035 3.782 3.055 6.872 6.908 6.907h2.42v-2.566h-2.292c-2.407.028-4.38-1.866-4.408-4.23-.029-2.362 1.901-4.298 4.308-4.326h.1c2.407 0 4.358 1.915 4.365 4.278v6.305c0 2.342-1.944 4.25-4.323 4.279a4.375 4.375 0 01-3.033-1.252l-1.851 1.818A7 7 0 0012.029 22h.092c3.803-.056 6.858-3.083 6.879-6.816v-6.5C18.907 4.963 15.817 2 12.036 2z", "Groq");

export const GeminiLogo = mark("0 0 24 24", "M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81", "Gemini");

/** A provider's mark, by the agent's provider id; none for the rest (they show their name only). */
export const PROVIDER_LOGOS: Record<string, Logo> = { groq: GroqLogo, gemini: GeminiLogo };
