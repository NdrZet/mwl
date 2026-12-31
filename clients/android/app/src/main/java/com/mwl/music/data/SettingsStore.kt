package com.mwl.music.data

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class AppSettings(
    val themeMode: AppThemeMode = AppThemeMode.SYSTEM,
    val dynamicColor: Boolean = false,
    val language: AppLanguage = AppLanguage.AUTO,
    val autoCacheMaxBytes: Long = OfflineCacheManager.DEFAULT_MAX_CACHE_BYTES,
    val translateTargetLang: String = "ru",
    val includeExternalRecs: Boolean = true,
    val flacOnlySearch: Boolean = false
)

class SettingsStore(context: Context) {
    private val prefs: SharedPreferences =
        (context.applicationContext ?: context).getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private val _settingsFlow = MutableStateFlow(load())
    val settingsFlow: StateFlow<AppSettings> = _settingsFlow.asStateFlow()

    val current: AppSettings
        get() = _settingsFlow.value

    private fun load(): AppSettings {
        val themeName = prefs.getString(KEY_THEME_MODE, AppThemeMode.SYSTEM.name)
        val themeMode = runCatching { AppThemeMode.valueOf(themeName ?: "") }
            .getOrDefault(AppThemeMode.SYSTEM)
        val langName = prefs.getString(KEY_LANGUAGE, AppLanguage.AUTO.name)
        val language = runCatching { AppLanguage.valueOf(langName ?: "") }
            .getOrDefault(AppLanguage.AUTO)
        val maxCacheBytes = prefs.getLong(
            KEY_AUTO_CACHE_MAX_BYTES,
            OfflineCacheManager.DEFAULT_MAX_CACHE_BYTES
        ).coerceIn(MIN_CACHE_BYTES, MAX_CACHE_BYTES)
        val targetLang = prefs.getString(KEY_TRANSLATE_TARGET_LANG, "ru")
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: "ru"

        return AppSettings(
            themeMode = themeMode,
            dynamicColor = prefs.getBoolean(KEY_DYNAMIC_COLOR, false),
            language = language,
            autoCacheMaxBytes = maxCacheBytes,
            translateTargetLang = targetLang,
            includeExternalRecs = prefs.getBoolean(KEY_INCLUDE_EXTERNAL_RECS, true),
            flacOnlySearch = prefs.getBoolean(KEY_FLAC_ONLY_SEARCH, false)
        )
    }

    fun setThemeMode(mode: AppThemeMode) {
        prefs.edit().putString(KEY_THEME_MODE, mode.name).apply()
        _settingsFlow.value = _settingsFlow.value.copy(themeMode = mode)
    }

    fun setDynamicColor(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_DYNAMIC_COLOR, enabled).apply()
        _settingsFlow.value = _settingsFlow.value.copy(dynamicColor = enabled)
    }

    fun setLanguage(language: AppLanguage) {
        prefs.edit().putString(KEY_LANGUAGE, language.name).apply()
        _settingsFlow.value = _settingsFlow.value.copy(language = language)
    }

    fun setAutoCacheMaxBytes(bytes: Long) {
        val clamped = bytes.coerceIn(MIN_CACHE_BYTES, MAX_CACHE_BYTES)
        prefs.edit().putLong(KEY_AUTO_CACHE_MAX_BYTES, clamped).apply()
        _settingsFlow.value = _settingsFlow.value.copy(autoCacheMaxBytes = clamped)
    }

    fun setTranslateTargetLang(lang: String) {
        val normalized = lang.trim().lowercase().ifEmpty { "ru" }
        prefs.edit().putString(KEY_TRANSLATE_TARGET_LANG, normalized).apply()
        _settingsFlow.value = _settingsFlow.value.copy(translateTargetLang = normalized)
    }

    fun setIncludeExternalRecs(include: Boolean) {
        prefs.edit().putBoolean(KEY_INCLUDE_EXTERNAL_RECS, include).apply()
        _settingsFlow.value = _settingsFlow.value.copy(includeExternalRecs = include)
    }

    fun setFlacOnlySearch(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_FLAC_ONLY_SEARCH, enabled).apply()
        _settingsFlow.value = _settingsFlow.value.copy(flacOnlySearch = enabled)
    }

    companion object {
        const val MIN_CACHE_BYTES: Long = 64L * 1024L * 1024L // 64 MB
        const val MAX_CACHE_BYTES: Long = 32L * 1024L * 1024L * 1024L // 32 GB

        private const val PREFS_NAME = "mwl_settings"
        private const val KEY_THEME_MODE = "theme_mode"
        private const val KEY_DYNAMIC_COLOR = "dynamic_color"
        private const val KEY_LANGUAGE = "language"
        private const val KEY_AUTO_CACHE_MAX_BYTES = "auto_cache_max_bytes"
        private const val KEY_TRANSLATE_TARGET_LANG = "translate_target_lang"
        private const val KEY_INCLUDE_EXTERNAL_RECS = "include_external_recs"
        private const val KEY_FLAC_ONLY_SEARCH = "flac_only_search"
    }
}
