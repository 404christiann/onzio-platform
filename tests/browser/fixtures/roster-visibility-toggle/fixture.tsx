import { createRoot } from "react-dom/client";
import guided from "@/components/admin/AdminGuided.module.css";
import type { Player } from "@/components/admin/roster/roster-model";
import { RosterPlayerCard } from "@/components/admin/roster/rose-city/RosterPlayerCard";
import roster from "@/components/admin/roster/rose-city/rose-city-roster.module.css";
import "@/styles/globals.css";

// Nationality stays empty so NationalityFlag (which needs ClubContext) never renders.
function player(id: string, name: string, number: number, active: boolean): Player {
  return {
    id, number, name, active, caption: null, nationality: "", position: "Midfielder", height: "", weight: "",
    hometown: "Portland, OR", age: 24, school: null, previous_club: null, photo_url: "", bio: null, pronunciation: null, foot: null,
  };
}

const players = [player("shown-player", "Shown Player", 8, true), player("hidden-player", "Hidden Player", 14, false)];
const theme = new URLSearchParams(window.location.search).get("theme") === "dark" ? "dark" : "light";

function Fixture() {
  return (
    <div className="admin-theme" data-admin-theme={theme}>
      <main className={`${guided.portal} admin-portal`}>
        <h1>Roster visibility toggle</h1>
        <ul className={roster.grid} style={{ padding: 16 }}>
          {players.map(p => (
            <RosterPlayerCard key={p.id} player={p} totals={undefined} flash={false} switching={false} onEdit={() => {}} onVisibleChange={() => {}} />
          ))}
        </ul>
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
