import { useEffect, useState } from "react";

const LINES = [
  "It works on our machine. Now it's your problem 😄",
  "It worked on our machine. Fingers crossed for yours 🤞",
  "No bugs here, only surprise features 🐛✨",
  "We shipped it. Please don't ask how it works 🤷",
  "Tested with full confidence and very little evidence 😎",
  "Ask anything. Correct answers cost extra 😅",
  "Have you tried restarting it? That's our premium support 🔁",
  "We fixed one bug and it had three babies 🐛",
  "Powered by coffee, prompts and pure hope ☕",
  "Our AI is very smart, except when you're watching 🤖",
  "Don't worry, the AI is also confused 🙃",
  "The deadline was yesterday. You're welcome 🚀",
  "Tokens are limited, but our love is unlimited ❤️",
  "Out of tokens? Time for a tea break ☕",
  "It's not slow, it's thinking very deeply 🧠",
  "No AIs were harmed. Some developers were 😵",
  "Compiled with love, debugged with tears 🥲",
  "It works! We're as surprised as you are 🎉",
];

const pickLine = (previous: number) => {
  // Skips the current line so every change is visible.
  const next = Math.floor(Math.random() * (LINES.length - 1));
  return next >= previous ? next + 1 : next;
};

export function TeamTagline() {
  const [index, setIndex] = useState(() => pickLine(LINES.length));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Rotate the line on a browser timer.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) setIndex(pickLine);
    }, 20_000);
    return () => window.clearInterval(timer);
  }, []);

  const line = `${LINES[index]} – AI Team`;
  return (
    <p className="min-w-0 truncate text-xs text-muted-foreground">
      <span key={index} className="inline-block animate-tagline-in motion-reduce:animate-none">
        {line}
      </span>
    </p>
  );
}
