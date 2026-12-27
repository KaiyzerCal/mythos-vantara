import { useEffect, useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  CommandDialog, CommandInput, CommandList, CommandEmpty,
  CommandGroup, CommandItem, CommandShortcut, CommandSeparator,
} from "@/components/ui/command";
import { HUBS } from "@/lib/navHubs";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const navigate = useNavigate();

  const run = useCallback((to: string) => {
    navigate(to);
    onOpenChange(false);
  }, [navigate, onOpenChange]);

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Navigate to... (type a page name)" />
      <CommandList>
        <CommandEmpty>No results found.</CommandEmpty>
        {HUBS.map((hub, i) => (
          <div key={hub.id}>
            {i > 0 && <CommandSeparator />}
            <CommandGroup heading={hub.label}>
              {hub.pages.map(page => (
                <CommandItem
                  key={page.to}
                  value={`${page.label} ${hub.label}`}
                  onSelect={() => run(page.to)}
                  className="cursor-pointer"
                >
                  <page.icon className="mr-2 h-4 w-4 text-muted-foreground" />
                  <span>{page.label}</span>
                  <CommandShortcut className="text-xs font-mono opacity-50">{page.to}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          </div>
        ))}
      </CommandList>
    </CommandDialog>
  );
}

export function useCommandPalette() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setOpen(prev => !prev);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  return { open, setOpen };
}
