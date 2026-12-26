# Keep kotlinx.serialization DTOs and generated serializers
-keepattributes *Annotation*, InnerClasses, Signature
-dontnote kotlinx.serialization.AnnotationsKt

-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}

-keep,includedescriptorclasses class com.mwl.music.data.**$$serializer { *; }
-keepclassmembers class com.mwl.music.data.** {
    *** Companion;
}
-keepclasseswithmembers class com.mwl.music.data.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep @kotlinx.serialization.Serializable class com.mwl.music.data.** { *; }
