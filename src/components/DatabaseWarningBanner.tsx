import { Link } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { useDatabaseHealth } from "@/hooks/useDatabaseHealth";

export function DatabaseWarningBanner() {
  const { overall, error, forbidden, isLoading } = useDatabaseHealth();
  if (forbidden || isLoading || (!error && overall === "ok")) return null;
  const crit = !!error || overall === "crit";
  return (
    <Link to="/system-health" className={`flex items-center gap-2 rounded border px-3 py-2 text-sm ${crit ? "border-red-500/50 bg-red-500/10 text-red-300" : "border-amber-500/50 bg-amber-500/10 text-amber-300"}`}>
      <AlertTriangle size={16} />
      {error ? "Database isn't answering — a freeze may be starting." : crit ? "Database is near its limits — freeze risk is high." : "Database health needs watching."}
      <span className="ml-auto underline">View</span>
    </Link>
  );
}
