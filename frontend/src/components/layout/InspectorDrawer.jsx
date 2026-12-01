import { useEffect, useRef } from "react";
import { AnimatePresence, motion as Motion } from "framer-motion";
import { X } from "lucide-react";
import { useLocation } from "react-router";
import { useUIStore } from "../../store/useUIStore";
import { useChatStore } from "../../store/useChatStore";
import { useSessionDetail } from "../../hooks/useSessions";
import { useActiveSession } from "../../hooks/useActiveSession";
import { useInspectorTimeline } from "../../hooks/useInspectorTimeline";
import { useIsMobile } from "../../hooks/useIsMobile";
import { cn } from "../../lib/cn";
import { handleTabKeyDown } from "../../lib/tabs";
import { MOTION_TRANSITION, useMotionSafe } from "../../lib/motion";
import { ActivityPanel } from "../inspector/ActivityPanel";
import { ArtifactsPanel } from "../inspector/ArtifactsPanel";
import { SourcesPanel } from "../inspector/SourcesPanel";

const TABS = [
  { id: "activity", label: "Activity" },
  { id: "artifacts", label: "Artifacts" },
  { id: "sources", label: "Sources" },
];

// Below `lg` the inspector is an overlay; at `lg` and up it is a static column.
const OVERLAY_QUERY = "(max-width: 1023px)";

export const InspectorDrawer = () => {
  const tab = useUIStore((state) => state.inspectorTab);
  const setInspectorTab = useUIStore((state) => state.setInspectorTab);
  const closeInspector = useUIStore((state) => state.closeInspector);
  const { sessionId, enabled } = useActiveSession();
  const { pathname } = useLocation();
  const isOverlay = useIsMobile(OVERLAY_QUERY);
  const reducedMotion = useMotionSafe();
  const prevPathRef = useRef(pathname);
  const sessionQuery = useSessionDetail(sessionId, { enabled });
  const activeTool = useUIStore((state) => state.activeTool);
  const activeArtifact = useUIStore((state) => state.activeArtifact);
  const activeSource = useUIStore((state) => state.activeSource);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const activePrompt = useChatStore((state) => state.activePrompt);
  const currentTools = useChatStore((state) => state.currentTools);
  const currentImages = useChatStore((state) => state.currentImages);
  const currentMemoriesUsed = useChatStore(
    (state) => state.currentMemoriesUsed,
  );
  const activeAttachments = useChatStore((state) => state.activeAttachments);
  const attachments = useChatStore((state) => state.attachments);

  const { activityCount, artifactsCount, sourcesCount } = useInspectorTimeline({
    messages: sessionQuery.data?.messages || [],
    isStreaming,
    activePrompt,
    currentTools,
    currentImages,
    currentMemoriesUsed,
    activeAttachments,
    attachments,
  });

  useEffect(() => {
    if (prevPathRef.current === pathname) return;
    prevPathRef.current = pathname;
    if (isOverlay) closeInspector();
  }, [pathname, isOverlay, closeInspector]);

  // Esc is handled in AppShell (it stops a running reply first).

  const counts = {
    activity: activityCount > 0 ? activityCount : activeTool ? 1 : 0,
    artifacts: artifactsCount > 0 ? artifactsCount : activeArtifact ? 1 : 0,
    sources: sourcesCount > 0 ? sourcesCount : activeSource ? 1 : 0,
  };

  return (
    <>
      <AnimatePresence>
        {tab && isOverlay && (
          <Motion.div
            key="inspector-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={MOTION_TRANSITION}
            className="fixed inset-0 z-40 bg-scrim"
            aria-hidden="true"
            onClick={closeInspector}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {tab && (
          <Motion.aside
            key="inspector-panel"
            initial={
              isOverlay
                ? reducedMotion
                  ? { opacity: 0 }
                  : { x: "100%" }
                : false
            }
            animate={isOverlay && !reducedMotion ? { x: 0 } : { opacity: 1 }}
            exit={
              isOverlay
                ? reducedMotion
                  ? { opacity: 0 }
                  : { x: "100%" }
                : { opacity: 0 }
            }
            transition={MOTION_TRANSITION}
            className="fixed inset-y-0 right-0 z-50 flex h-full w-full max-w-[420px] flex-col border-l border-line bg-panel lg:static lg:z-auto lg:w-[368px] lg:max-w-none"
            aria-label="Inspector"
          >
            <div className="flex h-10 shrink-0 border-b border-line">
              <div
                className="flex min-w-0 flex-1"
                role="tablist"
                aria-label="Inspector sections"
              >
                {TABS.map((item) => {
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      id={`inspector-tab-${item.id}`}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      aria-controls="inspector-panel"
                      tabIndex={active ? 0 : -1}
                      onClick={() => setInspectorTab(item.id)}
                      onKeyDown={(event) =>
                        handleTabKeyDown(
                          event,
                          TABS.map((t) => t.id),
                          tab,
                          setInspectorTab,
                          (id) => `inspector-tab-${id}`,
                        )
                      }
                      className={cn(
                        "relative flex flex-1 items-center justify-center gap-1.5 font-mono text-caption uppercase tracking-[0.12em] transition-colors",
                        active
                          ? "text-ink"
                          : "text-muted hover:bg-hover hover:text-ink",
                      )}
                    >
                      {item.label}
                      {counts[item.id] > 0 && (
                        <span className="text-caption text-note">
                          {String(counts[item.id]).padStart(2, "0")}
                        </span>
                      )}
                      {active && (
                        <span className="absolute inset-x-0 bottom-0 h-0.5 bg-accent" />
                      )}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={closeInspector}
                className="flex w-10 shrink-0 items-center justify-center border-l border-line text-muted hover:bg-hover hover:text-ink"
                aria-label="Close inspector"
                title="Close inspector"
              >
                <X className="size-3.5" />
              </button>
            </div>

            <div
              id="inspector-panel"
              role="tabpanel"
              aria-labelledby={`inspector-tab-${tab}`}
              className="min-h-0 flex-1 overflow-y-auto"
            >
              {tab === "activity" && <ActivityPanel />}
              {tab === "artifacts" && <ArtifactsPanel />}
              {tab === "sources" && <SourcesPanel />}
            </div>
          </Motion.aside>
        )}
      </AnimatePresence>
    </>
  );
};
