/**
 * Persists and loads the local user profile (name, avatar, presence status,
 * friend room key) to/from a JSON file inside the identity directory.
 *
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizePresenceStatus, generateAnonUsername } from "./utils.js";

export function createProfileStore(identity: Identity) {
  const profilePath = join(identity.dir!, "profile.json");

  /** Reads the profile from disk. Returns defaults with a random anon username if the file doesn't exist. */
  function loadProfile() {
    try {
      if (existsSync(profilePath)) {
        const saved = JSON.parse(readFileSync(profilePath, "utf-8"));
        return {
          fullName: saved.fullName || saved.name || identity.name,
          username: saved.username || saved.name || identity.name,
          avatar: saved.avatar || null,
          presenceStatus: normalizePresenceStatus(saved.presenceStatus),
          setupDone: Boolean(saved.setupDone),
        };
      }
    } catch {}

    const fallbackUsername =
      identity.name === "anon" ? generateAnonUsername() : identity.name;
    return {
      fullName: fallbackUsername,
      username: fallbackUsername,
      avatar: null,
      presenceStatus: "active",
      setupDone: false,
    };
  }

  /** Merges partial data into the existing profile, persists to disk, and returns the merged result. */
  function saveProfile(
    data: Partial<{
      fullName: string;
      username: string;
      avatar: string | null;
      presenceStatus: string;
      setupDone: boolean;
    }> | null,
  ) {
    const existing = loadProfile();
    const merged = {
      ...existing,
      ...data,
      presenceStatus: normalizePresenceStatus(
        data?.presenceStatus ?? existing.presenceStatus,
      ),
    };
    writeFileSync(profilePath, JSON.stringify(merged, null, 2));
    return merged;
  }

  return {
    profilePath,
    loadProfile,
    saveProfile,
  };
}
