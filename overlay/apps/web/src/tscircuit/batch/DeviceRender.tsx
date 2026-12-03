import type { AssetResource, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { CircuitBoard, PencilRuler } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { cn } from "~/lib/utils";

/** Where a device's files are, for asking the environment for one of them. */
export interface DeviceFileSource {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** A thread that has not been started yet reads files by folder, not by thread. */
  readonly draft: boolean;
  readonly cwd: string;
}

/** How far outside the scrolled area a render starts loading. */
const LOAD_AHEAD = "400px";

function RenderImage(props: {
  readonly source: DeviceFileSource;
  readonly image: string;
  readonly revision: string | null;
}) {
  const path = resolvePathLinkTarget(props.image, props.source.cwd);
  const resource: AssetResource = props.source.draft
    ? { _tag: "draft-workspace-file", cwd: props.source.cwd, path }
    : { _tag: "workspace-file", threadId: props.source.threadId, path };
  const url = useAssetUrlState(props.source.environmentId, resource, props.revision);
  if (url._tag !== "Success") return null;
  return (
    <img
      src={url.url}
      alt=""
      decoding="async"
      draggable={false}
      className="absolute inset-0 size-full object-contain"
    />
  );
}

/**
 * A device's board as its last build drew it. With hundreds of devices on screen only the ones
 * scrolled near are asked for, and a device with no render says why in its place.
 */
export function DeviceRender(props: {
  readonly source: DeviceFileSource;
  readonly image: string | null;
  readonly revision: string | null;
  readonly planned: boolean;
  /** True while the render is of sources that have changed since. */
  readonly outdated: boolean;
  readonly className?: string;
}) {
  const frame = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the frame's position in the scrolled list so a render is only fetched once it is close to view
  useEffect(() => {
    const element = frame.current;
    if (element === null || near) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: LOAD_AHEAD },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near]);

  const Placeholder = props.planned ? PencilRuler : CircuitBoard;
  return (
    <div
      ref={frame}
      className={cn(
        "relative overflow-hidden bg-black text-white/30",
        props.outdated && "[&>img]:opacity-60",
        props.className,
      )}
    >
      <Placeholder aria-hidden className="absolute inset-0 m-auto size-6" />
      {near && props.image !== null ? (
        <RenderImage source={props.source} image={props.image} revision={props.revision} />
      ) : null}
    </div>
  );
}
