import { Loader2, Zap } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useScenarios, useSimulateIncident } from "../../hooks/queries";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Skeleton } from "../ui/skeleton";
import { ErrorState } from "./common";

export function SimulateIncidentButton({ size = "lg", children }: { size?: "md" | "lg"; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="gold" size={size} onClick={() => setOpen(true)} className="relative">
        <Zap size={15} strokeWidth={2.2} />
        {children ?? "Simulate new incident"}
      </Button>
      <SimulateIncidentDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

export function SimulateIncidentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const q = useScenarios();
  const [picked, setPicked] = useState<string | null>(null);
  const sim = useSimulateIncident();
  const nav = useNavigate();
  const scenarios = q.data?.data ?? [];
  const sel = picked ?? scenarios[0]?.id ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>Simulate new incident</DialogTitle>
          <DialogDescription>
            Starts a synthetic incident and lets the agents investigate it end to end. {q.data?.source.kind === "live" ? "The backend creates and runs the scenario." : "Runs in the demo provider. No real systems are touched."}
          </DialogDescription>
        </DialogHeader>
        {q.isPending && <Skeleton className="h-40" />}
        {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
        <div role="radiogroup" aria-label="Scenario" className="grid gap-3">
          {scenarios.map((s) => (
            <button
              key={s.id}
              role="radio"
              aria-checked={sel === s.id}
              onClick={() => setPicked(s.id)}
              className={cn("rounded-lg border p-4 text-left transition-all", sel === s.id ? "border-gold bg-gold/10 shadow-glow" : "border-line hover:border-gold/40")}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[15px] font-medium text-ivory">{s.title}</span>
                <Badge tone={s.expectsAbstention ? "warning" : "success"}>{s.expectsAbstention ? "Expects AI abstention" : "Confident recovery path"}</Badge>
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-mute">{s.description}</p>
            </button>
          ))}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="gold"
            disabled={!sel || sim.isPending}
            onClick={() =>
              sel &&
              sim.mutate(sel, {
                onSuccess: ({ data }) => {
                  onOpenChange(false);
                  nav(`/incidents/${data.id}`);
                },
              })
            }
          >
            {sim.isPending ? <Loader2 size={14} className="animate-spin" /> : <Zap size={14} />}
            Start simulation
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
