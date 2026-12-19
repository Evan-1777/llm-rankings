package api

import (
	"context"
	"net/http"

	"llmrank/internal/store"
)

type displaySettingsResponse struct {
	ScorePercentageMode    bool `json:"scorePercentageMode"`
	ScorePercentageMaxMode bool `json:"scorePercentageMaxMode"`
	MaintenanceMode        bool `json:"maintenanceMode"`
}

type displaySettingsInput struct {
	ScorePercentageMode    *bool `json:"scorePercentageMode"`
	ScorePercentageMaxMode *bool `json:"scorePercentageMaxMode"`
	MaintenanceMode        *bool `json:"maintenanceMode"`
}

func toDisplaySettingsResponse(settings store.DisplaySettings) displaySettingsResponse {
	return displaySettingsResponse{
		ScorePercentageMode:    settings.ScorePercentageMode,
		ScorePercentageMaxMode: settings.ScorePercentageMaxMode,
		MaintenanceMode:        settings.MaintenanceMode,
	}
}

func (s *Server) getDisplaySettings(ctx context.Context) (store.DisplaySettings, error) {
	s.cache.mu.RLock()
	if s.cache.displaySettings != nil {
		settings := *s.cache.displaySettings
		s.cache.mu.RUnlock()
		return settings, nil
	}
	ver := s.cache.version
	s.cache.mu.RUnlock()

	settings, err := s.store.DisplaySettings(ctx)
	if err != nil {
		return store.DisplaySettings{}, err
	}
	s.cache.mu.Lock()
	if s.cache.version == ver {
		copySettings := settings
		s.cache.displaySettings = &copySettings
	}
	s.cache.mu.Unlock()
	return settings, nil
}

func (s *Server) handleGetDisplaySettings(w http.ResponseWriter, r *http.Request) {
	settings, err := s.getDisplaySettings(r.Context())
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, toDisplaySettingsResponse(settings))
}

func (s *Server) handlePutDisplaySettings(w http.ResponseWriter, r *http.Request) {
	var input displaySettingsInput
	if !s.readJSON(w, r, &input) {
		return
	}
	fields := map[string]string{}
	if input.ScorePercentageMode == nil {
		fields["scorePercentageMode"] = "请提供百分比模式设置"
	}
	if input.ScorePercentageMaxMode == nil {
		fields["scorePercentageMaxMode"] = "请提供最高分占比设置"
	}
	if input.MaintenanceMode == nil {
		fields["maintenanceMode"] = "请提供维护模式设置"
	}
	if len(fields) > 0 {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查显示设置", fields)
		return
	}
	settings := store.DisplaySettings{
		ScorePercentageMode:    *input.ScorePercentageMode,
		ScorePercentageMaxMode: *input.ScorePercentageMaxMode,
		MaintenanceMode:        *input.MaintenanceMode,
	}
	if err := s.store.UpdateDisplaySettings(r.Context(), settings); err != nil {
		s.internalError(w, err)
		return
	}
	s.invalidateDisplayCache()
	writeJSON(w, http.StatusOK, toDisplaySettingsResponse(settings))
}
