package com.t1a.sfmc.activity.config;

import lombok.Data;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.context.annotation.Configuration;

@Configuration
@ConfigurationProperties(prefix = "app.url")
@Data
@Slf4j
public class UrlConfig {

    private String execute;
    private boolean localhost;

    private void postConstruct() {
        log.warn("Deploying as localhost activity");
    }

}
