plugins {
    id("com.android.application")
}

repositories {
    google()
    mavenCentral()
}

// Opt-in only. Official CI/release retains the operational package and scheme.
val qaBuild = providers.gradleProperty("komaPrintQa").orNull == "true"

android {
    namespace = "br.com.koma.print.app"
    compileSdk = 36

    defaultConfig {
        applicationId = if (qaBuild) "br.com.koma.print.app.qa.mobile" else "br.com.koma.print.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 12
        versionName = if (qaBuild) "1.4.7-qa" else "1.4.7"
        val scheme = if (qaBuild) "koma-print-qa" else "koma-print"
        manifestPlaceholders["printScheme"] = scheme
        manifestPlaceholders["printLabel"] = if (qaBuild) "KÔMA Print QA Mobile" else "KÔMA Print"
        manifestPlaceholders["printIcon"] = if (qaBuild) "@mipmap/koma_print_qa_launcher" else "@mipmap/koma_print_launcher"
        buildConfigField("String", "PRINT_DEEP_LINK_SCHEME", "\"$scheme\"")
        buildConfigField("boolean", "KOMA_PRINT_QA", qaBuild.toString())
    }

    if (qaBuild) {
        sourceSets.getByName("debug") {
            manifest.srcFile("src/qa/AndroidManifest.xml")
            res.srcDir("src/qa/res")
        }
    }
    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

androidComponents {
    beforeVariants(selector().withBuildType("release")) {
        if (qaBuild) it.enable = false
    }
}

dependencies {
    implementation(project(":"))
}
