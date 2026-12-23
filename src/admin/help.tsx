import type { FC } from "hono/jsx";

/** Hilfebereich im Backend: wie das Rätsel funktioniert und wie man ein neues aufsetzt. */
export const HelpContent: FC = () => (
  <>
    <h1>Hilfe</h1>
    <p class="lead">So funktioniert das Rätsel-Tool, und so setzt du ein neues Rätsel auf.</p>

    <div class="card">
      <h2 style="margin-top: 0">Inhalt</h2>
      <ol style="margin: 0; padding-left: 20px; line-height: 1.8">
        <li><a href="#prinzip">Das Prinzip</a></li>
        <li><a href="#neu">Neues Rätsel aufsetzen, Schritt für Schritt</a></li>
        <li><a href="#alltag">Im Alltag</a></li>
        <li><a href="#gruppen">Wer sieht was?</a></li>
        <li><a href="#aktionen">Aktionen und Gutscheine</a></li>
        <li><a href="#fragen">Häufige Fragen</a></li>
      </ol>
    </div>

    <div class="card" id="prinzip">
      <h2 style="margin-top: 0">1. Das Prinzip</h2>
      <ul style="line-height: 1.6">
        <li><strong>Ein Rätsel = eine Adresse</strong>, z.B. <code>raetsel-space.ch/zueribriefing</code>. Jedes Rätsel hat eigene Wörter, Texte, Farben und Statistik.</li>
        <li><strong>Jeden Rätseltag gibt es ein neues Wort</strong> aus der Warteschlange. An den anderen Tagen bleibt das letzte Wort aktiv. Ein gespieltes Wort kommt erst wieder, wenn die ganze Liste durch ist. Dann geht es in zufälliger Reihenfolge von vorne los.</li>
        <li><strong>Der Link im Newsletter enthält eine persönliche ID.</strong> Daran erkennt das Rätsel, wer spielt (Member oder Nicht-Member), speichert Spielstand, Serie und Statistik und vergibt Gutscheine.</li>
        <li><strong>Ohne ID</strong> (z.B. über einen weitergeleiteten Link) kann man spielen, sieht danach aber nur die Box «Für den Newsletter anmelden».</li>
        <li>Der Link öffnet <strong>immer das Rätsel von heute</strong>, auch aus einer älteren Newsletter-Ausgabe.</li>
      </ul>
    </div>

    <div class="card" id="neu">
      <h2 style="margin-top: 0">2. Neues Rätsel aufsetzen</h2>

      <h3>Schritt 1 · Anlegen</h3>
      <p>
        Auf der Startseite <a href="/admin/new">«+ Neues Rätsel»</a>. Name (z.B. «6iBrief Worträtsel») und
        Slug eingeben. Der Slug ist der Teil der Adresse: «6ibrief» ergibt <code>/6ibrief</code>.
        Das Rätsel ist danach <strong>inaktiv</strong>, also öffentlich noch nicht erreichbar.
      </p>

      <h3>Schritt 2 · Allgemeine Einstellungen</h3>
      <ul style="line-height: 1.6">
        <li><strong>Newsletter-Plattform:</strong> Mailchimp oder beehiiv. Davon hängt der Link ab, der unten auf der Seite zum Kopieren steht.</li>
        <li><strong>Akzentfarbe</strong> für Buttons und Hervorhebungen.</li>
        <li><strong>Header (HTML)</strong>: Banner über dem Rätsel. Bilder mit voller Adresse einbinden.</li>
        <li><strong>Nicknames</strong> für die Rangliste, z.B. «Limmat-Luchs». Die Listen pflegst du unter <a href="/admin/nicknames">Nicknames</a>.</li>
        <li><strong>Text beim Teilen</strong>: wird unter das geteilte Ergebnis gehängt, z.B. mit Abo-Link.</li>
        <li><strong>Impressum-Link</strong> unten auf der Rätselseite.</li>
        <li><strong>Neues Wort an diesen Tagen</strong>: z.B. Mo bis Fr, wenn der Newsletter werktags erscheint.</li>
        <li><strong>Pausen</strong> (unten auf der Seite): z.B. Sommerpause. In dieser Zeit kommt kein neues Wort.</li>
      </ul>

      <h3>Schritt 3 · Wörter</h3>
      <p>
        Im Tab <strong>Wörter</strong> unter «Woher kommen die Wörter?» eine globale Wortliste wählen. Die Listen
        pflegst du unter <a href="/admin/lists">Wortlisten</a>, eine Liste kann mehreren Rätseln dienen. Jedes
        Rätsel nimmt das nächste Wort, das es noch nie hatte, und hat seine eigene Reihenfolge.
      </p>
      <p>
        In der Warteschlange siehst du, welches Wort an welchem Tag kommt. Per <strong>⠿</strong> ziehst du Wörter an
        einen anderen Tag, mit <strong>«＋ Einfügen»</strong> kommt ein neues Wort zuoberst (und automatisch in die
        Liste), mit <strong>✕</strong> löschst du ein Wort aus der ganzen Liste.
      </p>

      <h3>Schritt 4 · Zugang</h3>
      <ul style="line-height: 1.6">
        <li><strong>Member-Extras an/aus:</strong> Bei «An» sehen nur Member Statistik, Rangliste und Archiv. Nicht-Member sehen in ihren ersten 5 Spielen alles, danach verschwommen mit der gelben Member-Box. Gezählt werden beendete Tagesrätsel, pro Rätsel separat. Das Tagesrätsel ist immer für alle frei.</li>
        <li><strong>Membership-Link:</strong> Ziel des Knopfs «Member werden».</li>
        <li><strong>Ohne Newsletter-Link:</strong> Titel, Text, Button und Anmelde-Link der Box für Leute ohne ID.</li>
      </ul>

      <h3>Schritt 5 · Texte &amp; CTAs</h3>
      <p>
        Titel und Sprüche bei Sieg und Niederlage, getrennt nach <strong>Für alle</strong>, <strong>Member</strong> und
        <strong> Nicht-Member</strong>. Pro Spiel wird ein Spruch zufällig gezogen. Ein Text kann einen Button mit Link
        haben. Die <strong>Member-Box</strong> ist die gelbe Karte für Nicht-Member.
      </p>

      <h3>Schritt 6 · Testen</h3>
      <p>
        Im Kopf des Rätsels auf <strong>«/slug (Vorschau)»</strong> klicken. Die Vorschau funktioniert auch, solange das
        Rätsel inaktiv ist, und gilt 24 Stunden. Zum Testen als Newsletter-Leser:in hinten an die Adresse
        <code>&amp;id=testtest01</code> hängen (genau 10 Zeichen = Nicht-Member, mit einer <code>1</code> davor = Member).
        Jede ID kann das Tagesrätsel nur einmal spielen; für einen weiteren Versuch eine andere ID nehmen.
      </p>

      <h3>Schritt 7 · Aktivieren und in den Newsletter</h3>
      <ol style="line-height: 1.6">
        <li>In den Allgemeinen Einstellungen <strong>«Rätsel aktiv»</strong> anhaken und speichern.</li>
        <li>Den <strong>Link aus den Allgemeinen Einstellungen kopieren</strong> (Mailchimp: ein Link; beehiiv: zwei Links mit «Dynamic Content», einer für Member, einer für alle anderen).</li>
        <li>Den Link im Newsletter-Template einfügen. Die Platzhalter darin ersetzt die Plattform pro Empfänger:in, <strong>nicht von Hand ändern</strong>.</li>
        <li>Testversand an dich selbst und den Link anklicken: Das Rätsel muss dich erkennen (keine Anmelde-Box).</li>
      </ol>
    </div>

    <div class="card" id="alltag">
      <h2 style="margin-top: 0">3. Im Alltag</h2>
      <ul style="line-height: 1.6">
        <li><strong>Wörter:</strong> Mit Wortliste geht der Nachschub nie aus, nach dem letzten Wort beginnt eine neue, gemischte Runde. Nur bei Rätseln mit eigenen Wörtern ohne Liste musst du nachfüllen; die Übersicht warnt mit «wenig».</li>
        <li><strong>CTA für einen bestimmten Tag:</strong> In der Warteschlange beim Datum auf <strong>«+ CTA»</strong>. Der Text erscheint nur an diesem Tag, z.B. mit Link zum passenden Artikel.</li>
        <li><strong>Statistik:</strong> Spiele, Gewinnrate, Versuche und Klicks auf die Member-Teaser pro Tag.</li>
        <li><strong>Spieler:innen:</strong> Wer spielt wie oft und wie erfolgreich, mit Nickname, ID und CSV-Export.</li>
      </ul>
    </div>

    <div class="card" id="gruppen">
      <h2 style="margin-top: 0">4. Wer sieht was?</h2>
      <div style="overflow-x: auto">
        <table>
          <thead><tr><th></th><th>Member</th><th>Nicht-Member</th><th>Ohne ID</th></tr></thead>
          <tbody>
            <tr><td>Tagesrätsel</td><td>✓</td><td>✓</td><td>✓</td></tr>
            <tr><td>Zeit, Serie, Sprüche, Teilen</td><td>✓</td><td>✓</td><td>–</td></tr>
            <tr><td>Statistik, Rangliste, Archiv</td><td>✓</td><td>die ersten 5 Spiele, dann verschwommen*</td><td>–</td></tr>
            <tr><td>Zufallswort 🎲 (nur Worträtsel)</td><td>✓</td><td>die ersten 5 Spiele*</td><td>–</td></tr>
            <tr><td>Gelbe Member-Box</td><td>–</td><td>ab dem 6. Spiel*</td><td>–</td></tr>
            <tr><td>Box «Newsletter anmelden»</td><td>–</td><td>–</td><td>✓</td></tr>
            <tr><td>Gutschein bei Aktionen</td><td>✓</td><td>✓</td><td>nur Hinweis</td></tr>
          </tbody>
        </table>
      </div>
      <p class="hint">* bei «Member-Extras: An». Bei «Aus» sehen Nicht-Member immer alles. Ehemalige Member werden wie Nicht-Member behandelt.</p>
    </div>

    <div class="card" id="aktionen">
      <h2 style="margin-top: 0">5. Aktionen und Gutscheine</h2>
      <p>
        Im Tab <strong>Aktionen</strong> legst du z.B. «Gipfel der Woche» an: an welchen Wochentagen und ab wann sie läuft,
        für wen, mit Partner-Logo, Farbe und eigenen Sprüchen. Das Banner erscheint über dem Rätsel.
      </p>
      <p>
        Mit <strong>Gutschein</strong> bekommt, wer an einem Aktionstag gewinnt und über den Newsletter-Link spielt, einen
        persönlichen Gutschein. Er gilt <strong>nur an diesem Tag</strong> und wird an der Theke per Wischen eingelöst. Danach
        zeigt er 15 Minuten lang eine animierte Bestätigung, damit das Personal sieht, dass er frisch eingelöst wurde. Wie
        viele Gutscheine ausgegeben und eingelöst wurden, steht beim Bearbeiten der Aktion.
      </p>
    </div>

    <div class="card" id="fragen">
      <h2 style="margin-top: 0">6. Häufige Fragen</h2>
      <p><strong>Jemand wird nicht erkannt und sieht die Anmelde-Box.</strong><br />
        Er hat das Rätsel ohne Newsletter-Link geöffnet, z.B. auf einem anderen Gerät. Ein Klick auf den Link im Newsletter genügt; danach merkt sich auch dieses Gerät die ID.</p>
      <p><strong>Auf Laptop und Handy gespielt: Ist der Stand gleich?</strong><br />
        Ja, solange beide Male der Newsletter-Link benutzt wurde. Der Spielstand liegt auf dem Server, nicht im Gerät.</p>
      <p><strong>Ich habe ein falsches Wort in der Warteschlange.</strong><br />
        Mit ✕ löschen. Es verschwindet aus der Liste und bei allen Rätseln, die sie nutzen. Das heutige und bereits gespielte Wörter lassen sich nicht mehr ändern.</p>
      <p><strong>Ich will den Slug ändern.</strong><br />
        Geht in den Allgemeinen Einstellungen, ändert aber die Adresse. Den Link im Newsletter danach unbedingt neu kopieren.</p>
      <p style="margin-bottom: 0"><strong>Wie teste ich, ohne die echte Statistik zu verfälschen?</strong><br />
        Am besten in einem separaten, inaktiven Test-Rätsel (wie «Test Aktionen») über die Vorschau.</p>
    </div>
  </>
);
