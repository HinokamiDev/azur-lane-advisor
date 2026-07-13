import {
  ApiAdvisorFleetDetailResponse,
  ApiAdvisorFleetListResponse,
} from "../../../src/web-api/schemas.ts";
import { request } from "./request.ts";

/**
 * The Advisor's browser client. READ-ONLY by construction: there is no POST,
 * PATCH or DELETE here, because the advisor never changes the account.
 */
export function fetchAdvisorFleets(): Promise<ApiAdvisorFleetListResponse> {
  return request("/advisor/fleets", ApiAdvisorFleetListResponse);
}

export function fetchAdvisorFleet(fleetId: string): Promise<ApiAdvisorFleetDetailResponse> {
  return request(`/advisor/fleets/${encodeURIComponent(fleetId)}`, ApiAdvisorFleetDetailResponse);
}
