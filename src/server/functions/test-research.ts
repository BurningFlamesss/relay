// Compatibility names use the same authenticated admission and read boundary.
export {
  startResearchFn as testStartResearchFn,
  getResearchJobFn as testGetResearchJobFn,
  getResearchStatusFn as testResearchPollFn,
} from './research'
