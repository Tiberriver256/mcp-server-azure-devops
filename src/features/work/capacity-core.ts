import type {
  Activity,
  DateRange,
  IterationCapacity,
  TeamCapacity,
  TeamMemberCapacityIdentityRef,
} from 'azure-devops-node-api/interfaces/WorkInterfaces.js';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  compareText,
  parseIsoDateRange,
  roundCapacity,
  toIsoString,
  trimmedOrUndefined,
} from './planning-primitives.ts';

export const MAX_CAPACITY_PER_DAY = 24;
export const MAX_CAPACITY_ACTIVITIES = 50;
export const MAX_CAPACITY_DAYS_OFF = 200;

export interface CapacityActivityInput {
  readonly name?: string | undefined;
  readonly capacityPerDay: number;
}

export interface CapacityDayOffInput {
  readonly start: string;
  readonly end: string;
}

export interface CapacityPatchInput {
  readonly activities?: readonly CapacityActivityInput[] | undefined;
  readonly daysOff?: readonly CapacityDayOffInput[] | undefined;
}

export interface ValidatedCapacityPatch {
  activities?: Activity[];
  daysOff?: DateRange[];
}

export interface CapacityActivity {
  name?: string | undefined;
  capacityPerDay: number;
}

export interface CapacityDayOff {
  start?: string | undefined;
  end?: string | undefined;
}

export interface TeamMemberCapacity {
  teamMemberId?: string | undefined;
  displayName?: string | undefined;
  uniqueName?: string | undefined;
  activities: CapacityActivity[];
  daysOff: CapacityDayOff[];
  totalCapacityPerDay: number;
}

export interface TeamCapacitySummary {
  iterationId: string;
  memberCount: number;
  totalCapacityPerDay: number;
  totalDaysOff: number;
  capacityByActivity: CapacityActivity[];
  teamMembers: TeamMemberCapacity[];
}

export interface TeamCapacityTotal {
  teamId?: string | undefined;
  teamCapacityPerDay: number;
  teamTotalDaysOff: number;
}

export interface IterationCapacitySummary {
  iterationId: string;
  teamCount: number;
  totalIterationCapacityPerDay: number;
  totalIterationDaysOff: number;
  teams: TeamCapacityTotal[];
}

/**
 * Validate a capacity update. The REST PATCH replaces whole lists, so an
 * empty `daysOff` array is valid (it clears days off) but a request with
 * neither list is rejected as a no-op.
 */
export function validateCapacityPatch(
  input: CapacityPatchInput,
): ValidatedCapacityPatch {
  const { activities, daysOff } = input;
  if (activities === undefined && daysOff === undefined) {
    throw new AzureDevOpsValidationError(
      'Provide activities, daysOff, or both. A capacity update with neither would change nothing.',
    );
  }

  const patch: ValidatedCapacityPatch = {};

  if (activities !== undefined) {
    if (activities.length > MAX_CAPACITY_ACTIVITIES) {
      throw new AzureDevOpsValidationError(
        `activities may contain at most ${MAX_CAPACITY_ACTIVITIES} entries (received ${activities.length}).`,
      );
    }
    patch.activities = activities.map((activity, index) => {
      const perDay = activity.capacityPerDay;
      if (
        typeof perDay !== 'number' ||
        !Number.isFinite(perDay) ||
        perDay < 0 ||
        perDay > MAX_CAPACITY_PER_DAY
      ) {
        throw new AzureDevOpsValidationError(
          `Invalid activities[${index}].capacityPerDay '${String(perDay)}': must be a finite number between 0 and ${MAX_CAPACITY_PER_DAY} hours.`,
        );
      }
      const name = trimmedOrUndefined(activity.name);
      return {
        ...(name !== undefined ? { name } : {}),
        capacityPerDay: perDay,
      };
    });
  }

  if (daysOff !== undefined) {
    if (daysOff.length > MAX_CAPACITY_DAYS_OFF) {
      throw new AzureDevOpsValidationError(
        `daysOff may contain at most ${MAX_CAPACITY_DAYS_OFF} ranges (received ${daysOff.length}).`,
      );
    }
    patch.daysOff = daysOff.map((range, index) =>
      parseIsoDateRange(
        range.start,
        range.end,
        `daysOff[${index}].start`,
        `daysOff[${index}].end`,
      ),
    );
  }

  return patch;
}

function normalizeActivities(
  raw: readonly Activity[] | undefined,
): CapacityActivity[] {
  const activities: CapacityActivity[] = [];
  for (const entry of raw ?? []) {
    activities.push({
      name: trimmedOrUndefined(entry.name),
      capacityPerDay:
        typeof entry.capacityPerDay === 'number' ? entry.capacityPerDay : 0,
    });
  }
  return activities;
}

function normalizeDaysOff(
  raw: readonly DateRange[] | undefined,
): CapacityDayOff[] {
  const ranges: CapacityDayOff[] = (raw ?? []).map((range) => ({
    start: toIsoString(range.start),
    end: toIsoString(range.end),
  }));
  return ranges.sort(
    (a, b) =>
      compareText(a.start ?? '', b.start ?? '') ||
      compareText(a.end ?? '', b.end ?? ''),
  );
}

function sumCapacity(activities: readonly CapacityActivity[]): number {
  return roundCapacity(
    activities.reduce((total, activity) => total + activity.capacityPerDay, 0),
  );
}

export function normalizeTeamMemberCapacity(
  raw: TeamMemberCapacityIdentityRef,
): TeamMemberCapacity {
  const activities = normalizeActivities(raw.activities);
  return {
    teamMemberId: trimmedOrUndefined(raw.teamMember?.id),
    displayName: trimmedOrUndefined(raw.teamMember?.displayName),
    uniqueName: trimmedOrUndefined(raw.teamMember?.uniqueName),
    activities,
    daysOff: normalizeDaysOff(raw.daysOff),
    totalCapacityPerDay: sumCapacity(activities),
  };
}

function compareMembers(a: TeamMemberCapacity, b: TeamMemberCapacity): number {
  return (
    compareText(a.displayName ?? '', b.displayName ?? '') ||
    compareText(a.teamMemberId ?? '', b.teamMemberId ?? '')
  );
}

/**
 * Total hours per day for each activity name across all members, ordered by
 * activity name. Members without an activity name share one unnamed bucket.
 */
export function aggregateCapacityByActivity(
  members: readonly TeamMemberCapacity[],
): CapacityActivity[] {
  const totals = new Map<string, number>();
  for (const member of members) {
    for (const activity of member.activities) {
      const key = activity.name ?? '';
      totals.set(key, (totals.get(key) ?? 0) + activity.capacityPerDay);
    }
  }
  return [...totals.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([name, total]) => ({
      name: name === '' ? undefined : name,
      capacityPerDay: roundCapacity(total),
    }));
}

export function normalizeTeamCapacity(
  raw:
    | TeamCapacity
    | {
        readonly count?: number;
        readonly value?: readonly TeamMemberCapacityIdentityRef[];
      }
    | readonly TeamMemberCapacityIdentityRef[]
    | null
    | undefined,
  iterationId: string,
): TeamCapacitySummary {
  const rawMembers: readonly TeamMemberCapacityIdentityRef[] = Array.isArray(
    raw,
  )
    ? raw
    : raw && 'teamMembers' in raw && Array.isArray(raw.teamMembers)
      ? raw.teamMembers
      : raw && 'value' in raw && Array.isArray(raw.value)
        ? raw.value
        : [];
  const teamMembers = rawMembers
    .map(normalizeTeamMemberCapacity)
    .sort(compareMembers);
  const serviceTotalCapacity =
    raw &&
    !Array.isArray(raw) &&
    'totalCapacityPerDay' in raw &&
    typeof raw.totalCapacityPerDay === 'number'
      ? raw.totalCapacityPerDay
      : undefined;
  const serviceTotalDaysOff =
    raw &&
    !Array.isArray(raw) &&
    'totalDaysOff' in raw &&
    typeof raw.totalDaysOff === 'number'
      ? raw.totalDaysOff
      : 0;
  return {
    iterationId,
    memberCount: teamMembers.length,
    totalCapacityPerDay:
      serviceTotalCapacity ??
      roundCapacity(
        teamMembers.reduce(
          (total, member) => total + member.totalCapacityPerDay,
          0,
        ),
      ),
    totalDaysOff: serviceTotalDaysOff,
    capacityByActivity: aggregateCapacityByActivity(teamMembers),
    teamMembers,
  };
}

export function normalizeIterationCapacity(
  raw: IterationCapacity | null | undefined,
  iterationId: string,
): IterationCapacitySummary {
  const teams: TeamCapacityTotal[] = (raw?.teams ?? [])
    .map((team) => ({
      teamId: trimmedOrUndefined(team.teamId),
      teamCapacityPerDay: team.teamCapacityPerDay ?? 0,
      teamTotalDaysOff: team.teamTotalDaysOff ?? 0,
    }))
    .sort((a, b) => compareText(a.teamId ?? '', b.teamId ?? ''));
  return {
    iterationId,
    teamCount: teams.length,
    totalIterationCapacityPerDay:
      raw?.totalIterationCapacityPerDay ??
      roundCapacity(
        teams.reduce((total, team) => total + team.teamCapacityPerDay, 0),
      ),
    totalIterationDaysOff:
      raw?.totalIterationDaysOff ??
      teams.reduce((total, team) => total + team.teamTotalDaysOff, 0),
    teams,
  };
}
