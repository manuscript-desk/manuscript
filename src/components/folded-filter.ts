import { defaultFilter } from "cmdk";
import { searchFold } from "@/lib/thesis/latex";

export function foldedFilter(value: string, search: string, keywords?: string[]): number {
  return defaultFilter(searchFold(value), searchFold(search), keywords?.map(searchFold));
}
