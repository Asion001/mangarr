import type { S } from "../../api/client";
import { genreName } from "../../lib/genres";
import { t } from "../../lib/i18n/core";

/** recommendationReason says why a title is recommended. */
export function recommendationReason(item: S["DiscoverLibraryItem"]) {
  switch (item.reason) {
    case "matches-genres":
      return t("Based on your {genres} reading", { genres: item.matchingGenres?.map(genreName).join(" · ") || t("library") });
    case "followed":
      return t("You follow this series");
    case "recently-added":
      return t("Recently added to your library");
    default:
      return "";
  }
}
