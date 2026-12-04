import type { S } from "../api/client";

type Choice = S["LibraryChoice"];

/**
 * pickedLibrary is the library an edition goes to: the one picked if it
 * still takes the language, else the preferred one (where the title's
 * other editions are) if it does, else the first that takes it.
 */
export function pickedLibrary(choices: Choice[] | undefined, picked?: number, preferred?: number): Choice | undefined {
  const list = choices ?? [];
  return list.find((c) => c.id === picked) ?? list.find((c) => c.id === preferred) ?? list[0];
}
