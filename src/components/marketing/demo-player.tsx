import { CirclePlay } from "lucide-react";
import { videoLength, type DemoVideoFile } from "@/lib/marketing/demo-videos";
import { cn } from "@/lib/utils";

/**
 * One of the built-in demo videos (public/videos): the browser's own player, nothing loaded until
 * it's played (only the still), and what it shows written out underneath for anyone who can't watch.
 */
export function DemoPlayer({ video, title, className }: { video: DemoVideoFile; title: string; className?: string }) {
  return (
    <figure className={cn("overflow-hidden rounded-card border border-border-strong bg-black shadow-xl shadow-black/20", className)}>
      <video
        poster={video.poster}
        controls
        preload="none"
        playsInline
        aria-label={`${title} (${videoLength(video.seconds)}, no sound)`}
        className="block aspect-video w-full bg-black"
      >
        <source src={video.src} type="video/mp4" />
        Your browser can&apos;t play this video. <a href={video.src}>Download it</a> instead.
      </video>
      <figcaption className="border-t border-border bg-surface px-4 py-3 text-xs text-muted">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <CirclePlay aria-hidden="true" className="size-3.5 text-accent" />
          <span>
            {videoLength(video.seconds)} · no sound, captions on screen · recorded in Baba with sample data for a made-up café
          </span>
        </p>
        <details className="mt-2">
          <summary className="cursor-pointer font-medium text-foreground">What happens in this video</summary>
          <p className="mt-1.5 leading-relaxed">{video.description}</p>
        </details>
      </figcaption>
    </figure>
  );
}
