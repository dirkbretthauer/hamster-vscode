# Körnerreihen ernten

**Geschichte** – Zwei Reihen Körner liegen im Feld, jeweils mit einem Feld Abstand. Der Hamster will beide Reihen abernten, ohne ein Korn zu vergessen.

**Aufgabe** – Der Hamster erntet die erste Reihe, wechselt zur zweiten und erntet auch sie.

**Technik** – **Funktionen.** Zerlege das Problem in kleine, benannte Teile und baue sie ineinander:

- `zweiVor()` geht zwei Felder.
- `zweiVorUndNimm()` ruft `zweiVor()` auf und nimmt dann ein Korn.
- `ernteReihe()` ruft `zweiVorUndNimm()` mehrmals auf.

Weil es `rechtsUm()` nicht gibt, schreibst du dir diese Funktion selbst (dreimal `linksUm();`).
